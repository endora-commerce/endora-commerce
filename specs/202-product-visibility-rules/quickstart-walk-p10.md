# Quickstart walk, Phase 10 (T099) and checkpoint-2 condition C4

Tip a7c6ca3d00 (feat/193-product-visibility-rules-b). 2026-11-30. QA run in a real Chromium (Playwright),
Polish admin first, English spot check. Stack: own Postgres/Redis/Meilisearch containers, fresh database
from `pnpm run setup`, backend :3151, admin :3152, storefront :3153 (storefront resolved to channel X through
`SALES_CHANNEL_HOST_MAP` on a second host name of the same backend). Screenshots live outside the repo, in
the QA scratch dir `p10/shots/` (88 files, names quoted below).

Fixture: currency A = EUR (base book), B = PLN (regular everyone book bound to channel X). Roles rep-domestic,
rep-export, manager, rep-unrestricted (each with `rfqs:handle`), catalog-clerk (no `rfqs:handle`), ops-admin (`*`),
platform administrator. Products: P1 A>0, P2 B>0, P3 both>0, P4 A=0, P5 unpriced, P6 configurable (one A-priced,
one unpriced variant), plus P7 (A>0, flag F false), added by QA. So rep-domestic expects 4 (P1, P3, P6, P7), not 3.

## Results

| Step | Result | Evidence |
|---|---|---|
| US2-1 module ships off, config screen absent while off, switching on applies at once, description text | PASS | `01-config-module-off` (page not found while off), `02-modules-pvr-description` (pl text matches FR-076), `04-config-after-enable` (4 roles "see no products"; platform_admin/ops-admin "cannot be mapped"; catalog-clerk unrestricted). Switch-on has no confirm step; switch-off asks "Czy na pewno?" (`off-00-disable-confirm-pl`). |
| US2-2 categories domestic/export/management | PASS | `us2-01-categories`, `spot-config-en` |
| US2-3 designation: B book on X; draft accepted "not in force"; non-qualifying book refused | PASS | `us2-02/03` (PLN: "B everyone X · Kanał X, Obowiązuje"). API: draft EUR book accepted, `inForce:false, reason:not_active`; PLN book for EUR refused `422 DESIGNATION_INVALID` (translated message, `currency_mismatch`). A customer-group book could not be built (no customer group in the fixture); the currency-mismatch refusal stands in for it. |
| US2-4 mappings; ops-admin refused; role list shows mapping | PASS | `us2-04-roles-mapped`; ops-admin `PUT role-mappings` answers `409 ROLE_NOT_MAPPABLE` with a pl message |
| US2-4b unmap of a role holding `rfqs:handle` asks first; role without it applies at once (new item b) | PASS | pl: dialog "Usunąć przypisanie roli rep-export? / Ta rola obsługuje zapytania ofertowe. Dopóki nie zostanie ponownie przypisana, nie będzie widzieć żadnych produktów." Cancel keeps the mapping, confirm removes it. catalog-clerk: no dialog, applied at once. en identical behaviour. `us2-05..07` (pl), `-en` variants |
| US1-1 rep-domestic: list, variants, B-only URL, global search | PASS | list P1, P3, P6, P7 (`us1-rep-domestic-products-pl`, note "Twoja rola widzi tylko produkty z kategorii widoczności: domestic"); B-only URL "Nie znaleziono produktu." (`us1-rep-domestic-urlB-pl`; API `404 PRODUCT_NOT_FOUND`); global search 0 hits while admin finds it; variants of P6: only the A-priced one (admin sees both); list is `private, no-store` |
| US1-2 manager / rep-unrestricted / ops-admin / platform admin | PASS | manager sees P1-P4, P6, P7 (A=0 included, P5 unpriced not); the other three see all 7; rep-export sees P2, P3 |
| US1-3 B row change reaches the export user | PASS | measured 0.07 s (budget 60 s) |
| US1-4 end date of the designated book in the past | PASS | export user's list empty from the next request; config shows "Nie obowiązuje: poza harmonogramem cennika" (`us1-04-designation-outside-schedule-pl`) |
| US1-5 designate another B book | PASS | export user: empty, then new answer after 3.1 s (budget 150 s). Channel membership did not move (the walk's rule has no B condition, so no flicker case exists in this fixture; covered by `website-rule-timing.test.ts`) |
| US1-6 FR-094 price-book rows as rep-export | PASS | `GET rows` lists only visible rows (hidden zero-price P4 row absent); dry-run replace removes only P5 (`removed:["QA-P5"]`); real replace keeps the hidden P4 row; `rowCount` 2 equals the 2 rows listed; rep-unrestricted replace deletes the P4 row too |
| US1-7 FR-085 CSV as rep-domestic | PASS | export/import products and export/import stock: all four `403 FORBIDDEN` (pl message). rep-unrestricted: exports `200`, imports reach body validation (422/400, not 403). Module off: rep-domestic export `200` |
| US4-1 rule "flag F AND price in A > 0", attach to X, preview, confirm | PASS | preview "Produkty dołączane: 3, opuszczające: 0" = P1, P3, P6 (`sc006-04-attach-preview`, `sc006-05-attached`) |
| US4-2 storefront on X shows exactly the admitted products | PASS | see C4 |
| US4-3 manual add/remove on governed X; new product meeting the rule | PASS | `PUT/DELETE chan-x/product/..` answer `409 CHANNEL_MEMBERSHIP_GOVERNED`, pl message names the rule; membership unchanged. New product P8 not on X at create, admitted after 24.6 s (budget 5 min) |
| US4-4 connector-shaped `applyScopes` with per-language / channel status | BLOCKED in the browser (needs a connector). Ran the integration tests instead | `pending-admission-values.test.ts` 9/9 green; `admission.test.ts` 16/16, `admission-bulk-undo.test.ts` 1/1, `website-rule.test.ts` 22/22 (own Postgres + Redis) |
| US4-5 archive a member / deactivate another | PASS | both left X after 18.3 s; still absent 60 s later (not re-admitted) |
| US4-6 zero-channel exception (default channel governed too) | PASS | rule attached to the default channel (preview join 0 / leave 57); new product meeting the rule ends on no channel, admin finds it (`200`), admitted to both after 9.1 s |
| US4-7 detach | PASS | membership unchanged after detach; manual add to the detached channel `201`; to X (still governed) `409` |
| US4-8 (T103) edit of a saved attached rule | PASS | see C4 |
| Off state | PASS | module off: rep-domestic list returns all 61 products (still `private, no-store`), overview `503 MODULE_DISABLED`, hidden product `200`, CSV `200`, manual add/remove on X `201`/`200`, 0 module job lines in 25 s. On: config back (3 categories), reconcile logged "website rule reconciled after the module was switched off or on", flags queue active |
| Gated section (spec 192 quote steps) | NOT RUN | gated on spec 192 |

New since the last walk:

| Item | Result | Evidence |
|---|---|---|
| (a) bulk edit status active, inactive member of governed X refused with translated reason, other product switched on | PASS | inline path (2 products): P3 "Niepowodzenie: Nie włączony: należy do kanału sprzedaży, którego produkty wynikają z reguły. Zmień jego status w edytorze produktu", P2 became active (DB), P3 stayed inactive (`4a-04-result-pl`). Async path (53 products): operation completed 52 ok / 1 failed; detail page shows the same reason in words, no raw code (`4a-05`, `4a-08`). The P3 membership was set in the bridge table by QA (an inactive member exists in real use only inside the eviction window). The reason does not name the rule (the API error text does). |
| (b) unmap prompt wording | PASS | see US2-4b |
| (c) Website rules help no longer says "available to the sales team" | PASS | help popover pl: "Reguła witryny decyduje, które produkty oferuje kanał sprzedaży: aktywny produkt jest w kanale dokładnie wtedy, gdy spełnia regułę. Odłączenie reguły zostawia produkty kanału bez zmian." (`4c-rules-help-pl`, `-en`); no "sales team" string left in module i18n |

Escaped-defect checks: no raw error codes, enum values or stack traces seen in any screen; empty submits in the
category and rule dialogs show inline messages, `input:invalid` count 0 (no native bubbles); pl and en key sets of the
module are identical; refused requests (409 governed, 403 CSV, bulk refusal, version conflict) left membership, rows and
statuses unchanged; empty state "Brak kategorii widoczności", loading, error and read-only states seen.

## SC-006

Scripted run, stopwatch from the first configuration screen to the confirmed website-rule preview: create category
(name, currency, threshold), map role, open website rules, create rule (name, attribute and value, price condition),
attach to X, preview, confirm: **4.5 s**, 9 clicks, 11 field entries (`sc006-01..05`). Human estimate: about 20
interactions, 2 typed names: roughly 1.5 to 2.5 minutes. Target < 5 minutes: met. Preview itself took 2.4 s on 7 products.

## C4 verdict: PASS

- US4-2, real storefront on X (browser): listing 3 products = P1, P3, P6 (the preview's members). Non-members P2 (B-only),
  P4 (A=0), P5 (unpriced), P7 (flag off) are absent from listing, search page and type-ahead, and their product URLs answer
  a 404 page; member URLs answer 200 (`c4-sf-listing`, `c4-sf-search-page`, `c4-sf-pdp-member`, `c4-sf-pdp-nonmember`,
  `c4-sf-typeahead-*`). After P3 was deactivated and P8, P9 admitted, the listing and type-ahead followed (P1, P6, P8, P9)
  and the P3 URL answered 404 (`c4b-*`).
- T103: saved rule attached to X, condition changed to "has a price, also zero", editor goes to "Podgląd zmian" and shows
  "dołączane 1 / opuszczające 0"; membership unchanged while the preview is open; after "Potwierdź i zastosuj" membership =
  P1, P4, P6, P8 and the rule definition/version 2 in the DB match (`c4-t103-01..03`). Stale edit: second tab changed and
  confirmed the rule (version 3), first tab's preview answers "Zasób został zmieniony przez inny proces." with a
  "Wczytaj aktualną wersję" button; membership unchanged; reload loads the new conditions (`c4-t103-04`, `-05`).

## Findings (no [block])

1. LOW, no-permission state: a role with `product_visibility:read` and `catalog:read` but without `sales_channels:read`
   (QA role `pvr-reader`) sees the banner "Nie udało się wczytać kanałów sprzedaży." on both screens and "Nieznany kanał
   sprzedaży" for the governed channel on the website rules screen (`states-reader-readonly`, `states-reader-rules`).
   Repro: create that role and user, open /product-visibility/website-rules. Suggest the overview return the channel name.
2. OBSERVATION, storefront cache: after the rule evicted P3, `/en/search?q=QA` (visited once, earlier) still listed P3 on the
   first request, then was correct on the next (Next data cache, `revalidate: 60`, stale-while-revalidate). Listing, type-ahead
   and the PDP were already correct. An idle query can therefore show the old set to its first visitor past the 5-minute
   bound; worth confirming that a membership change posts the `catalog:products` revalidate tag.
3. COSMETIC: the price threshold select in the rule editor clips its longer option ("ma cenę katalogową, także zero („brak")
   at 1366 px (`c4-t103-02-change-preview-pl`).
4. NOTE (outside 202): the bulk-edit dialog names the channel "Channel X" in the Polish admin while the 202 screens show
   "Kanał X"; the product-not-found page offers "Spróbuj ponownie".

## Not covered

Spec 192 gated steps; a real connector for US4-4; mobile widths (C2 re-check belongs to the designer); a customer-group
book for the `DESIGNATION_INVALID` case (a currency-mismatch book was used); the 150 s bound under 50 000 products
(SC-008); the production build of the storefront (dev server used).
