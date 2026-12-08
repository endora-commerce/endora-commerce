# Spec 202 product visibility rules — cross-artifact analysis

Analyzed: `feat/193-product-visibility-rules` @ `1324af947` (spec, plan, research, data-model, contracts, tasks, threat-model, quickstart; constitution I, III, VIII, XI, XIII, XVII). Read-only, no builds/tests. Date 2026-11-25. Saved by the coordinator from the product-owner's report.

**Verdict: not clean** — 1 CRITICAL, 3 HIGH, 10 MEDIUM, 17 LOW.

## Upstream drift and dependencies

| Check | Result |
| --- | --- |
| `origin/master` after fetch | `c3e8a8755`, unchanged on every touched path |
| Spec 192 (#1901) | Issue open, no PR; branch only on fork `feat/192-quote-request-draft-share` @ `bd1edae62` (+13 since `6f4259f45`). No `orders/` or `admin-kit/` file; touches `carts/.../cart-conversion-service.ts`, `contracts/src/errors.ts`, OpenAPI baseline, migrations registry (conflict risk with T004, T008, T025). |
| Related open PR | #1914 quote_requests port — re-measure before Phase 9a |

## Findings

| ID | Severity | Location | Summary | Fix owner |
| --- | --- | --- | --- | --- |
| C1 | CRITICAL | T082, T085, T048; FR→test map | Test-first (Principle III) missing: clone-to-quote refusal (FR-039), `noFixedPrice` row field, assistant-tool scoping (test only in 5c after T048) | architect |
| H1 | HIGH | T049, T068, T070; R-10, R-11 | FR-059/092/093 not wired for `product.scoped_values.import` (connector `applyScopes` + CSV import, `scoped-values-import.ts:304`), `product.bulk_update.undo` (`bulk-operation.service.ts:727`), maybe `copy_to_channels` (`scoped-values.commands.ts:324`); refusal seam is `resolveRequestScope` → `scoped-values-state.ts:204`, T070 targets wrong lines; read side `scoped-values-read.service.ts:324` also refuses non-member scopes | architect |
| H2 | HIGH | FR-090, FR-092, FR-093; ports §2 `excludedOnlyByRule`; R-18; T089 | "Channel-scoped status inactive / moving to active" undefined: channel row vs per-language statuses; do cells stored pending admission count | product-owner → owner |
| H3 | HIGH | FR-043, FR-074; T087 | Only English "no fixed price" pinned; fixed Polish text must be pinned ("brak ustalonej ceny") | product-owner |
| M1 | MEDIUM | quickstart US2 step 1 | Contradicts OQ-G (`*` roles); missing walks for I-2, FR-090–093, US4-9/10/11, Q-2 rebuild | architect |
| M2 | MEDIUM | T017, T020, T071; admin-api | TM-4c 403-with-manage case unbuildable after FR-026 → keep as unit-tested defence in depth | architect |
| M3 | MEDIUM | T050, T051–T054, T044 | Off-state tests missing for 5c surfaces, price-book grid, flags worker | architect |
| M4 | MEDIUM | plan § Parallel builders; T046, T058, T068, T070, T044 | Stream ownership overlaps (sales_channels in T046, admissions ledger writer, PL/manifest.ts), undeclared cross-stream edges, T068 wrongly [P] | architect |
| M5 | MEDIUM | checkpoints 1–3 | Scopes don't match the 192 gate | architect |
| M6 | MEDIUM | plan Complexity row 2; R-10 | Zero-channel exception (waiving at-least-one-channel floor) not in spec | product-owner |
| M7 | MEDIUM | FR-043; admin-api §3; T083, T086, T087 | Quote-line marker has no contract field/test | architect |
| M8 | MEDIUM | spec Dependencies/F3; plan § Sequencing; tasks drift command | Stale 192 facts; drift command misses carts, inventory, import_export, contracts, kernel ports | product-owner + architect |
| M9 | MEDIUM | T042, T047, T021, T037/T039 | Planned behaviour without FR (bulk ops, aggregates, extra overview warnings, `no-store` vs SC-003/FR-073) | product-owner |
| M10 | MEDIUM | FR-076; T077 | Activation text "turning on applies FR-023 at once" untasked/untested | architect |

## LOW
Spec (product-owner): 1 stale Status line; 2 Dependencies still says 9b gate is open; 3 terminology drift (offer-creation/quote-handling/`rfqs:handle`, Q-1/Q1); 4 glossary note: "restricted" includes fail-closed vs port `restricted` kind.
Threat model: 5 old task ids in §3 (pointer to tasks.md map); 6 `liftable` vs `mapping_without_effect`; 7 TM-11 per-channel admin scope unmapped (platform has none — record).
Plan/contracts/tasks (architect): 8 admin-api §2 heading/OQ-D wording; 9 table counts 3+3 vs 4+4; 10 T056 409 without error code; 11 T091 catalog facts via ports only; 12 T059 assert `membership_changed` per rule change; 13 US1-20 explicit in T080; 14 SC-006 timing in T099; 15 Verification lines miss T060/T088/T076 tests; 16 FR-060 integration case; 17 `website_rule_admissions` cleanup on detach.

## Coverage
67 FRs all tasked (partial: FR-039 C1, FR-043 M7, FR-076 M10, FR-092/093 H1); 9 SCs (SC-006 unmeasured); 99 tasks; TM-1..16 mapped (gaps TM-11, TM-4c); all phases ≤ 10 tasks with Verification lines; pl+en covered except H3. Owner answers given with uncertainty (OQ-B, OQ-H) to confirm at acceptance.

**Next:** close C1, H1, H2, H3 (+ MEDIUM), re-run analyze; implementation blocked until clean.

## Round 2 — 2026-11-25

Analyzed `503f528fb` (read-only). `origin/master` `c3e8a8755`, 0 commits on widened drift paths. Spec 192: issue #1901 open, no PR, fork branch `3c740f2c0` (+14 since `bd1edae62`, near done); overlap now also `contracts/src/index.ts`, `error-code-routing/reference-ledgers.ts`, `_i18n/i18n/{en,pl}.json`, `carts/docs/carts.md`. PR #1914 open.

**Verdict: not clean** — 0 CRITICAL, 1 HIGH, 7 MEDIUM, 8 LOW (new). Round 1: all closed (H1 code-verified) except M5 partly (→ N4).

| ID | Severity | Location | Summary | Fix owner |
| --- | --- | --- | --- | --- |
| N1 | HIGH | ports §2 `excludedOnlyByRule`; R-18; T089, T091; FR-090 vs FR-093 | For a rule-excluded (non-member) product every stored channel status is pending or left over; FR-093 says pending ones don't count, FR-090 drops "inactive by channel status"; plan can't tell them apart. T091 unbuildable as specified; T089 setup undefined | architect / owner |
| N2 | MEDIUM | data-model `website_rule_admissions`; T058, T068 | Hook token removals vs "only apply job writes": FR-093 exemption lost after re-admission | architect |
| N3 | MEDIUM | data-model flag note; T068; R-11 | "channel-scoped" wording: per-language write could consume exemption | architect |
| N4 | MEDIUM | checkpoint 2 | Accepts US4-10/12 which are gated (9b) | architect |
| N5 | MEDIUM | T037 | FR-079 governed-channel case needs stream B; undeclared edge | architect |
| N6 | MEDIUM | T070; R-11 read side; FR-093 | Pending values accepted from admin save/copy/read without FR | product-owner / architect |
| N7 | MEDIUM | FR-043 pl text; FR-031/033/036/079/086 | No clarification entry for these; proposals list incomplete | product-owner + owner |
| N8 | MEDIUM | T065 | `sales_channels` FR-082 sweep has no failing test | architect |

LOW: L1 `scoped-values.service.ts:50` caller missing in T070; L2 192 tip/overlap files stale; L3 T077 before T078; L4 threat-model:200 warnings vs FR-086; L5 `no-store` with module absent; L6 checkpoint 1 range FR-074/076; L7 quickstart FR-079 + zero-channel walks; L8 Status line.

Related client-side finding (TM analyze round 2): a PIM connector under a "follow publish" policy writes an inactive channel status for a product hidden in every language and creates it globally inactive — interacts with N1.

## Round 3 — 2026-11-25

Analyzed `dda1f554a` (read-only). `origin/master` `c3e8a8755`, 0 commits on widened paths (incl. `crm`, `projects`). Spec 192: issue open, no PR, fork `53db5236f` (+1 docs-only: `docs/docs/upgrading-an-instance.md` en+pl, carts docs, changeset). PR #1914 open. R-19 verified (CRM "create from opportunity" only navigates to `/orders/new`, `/quote-requests/new`; CRM/projects only read orders/quotes).

**Verdict: analyze clean** — 0 CRITICAL, 0 HIGH, 2 MEDIUM, 5 LOW. Round 2: N1–N8, L1–L7 closed; L8 deferred.

| ID | Severity | Location | Summary | Fix owner |
| --- | --- | --- | --- | --- |
| R1 | MEDIUM | tasks checkpoint 2 | Gated US4-13 not excluded | architect |
| R2 | MEDIUM | tasks Phase 9b preamble | Still "pending values do not count" vs N1 | architect |
| R3 | LOW | research R-11; plan OQ-F row | "written only by the apply job"; "channel-scoped" wording | architect |
| R4 | LOW | T090 | No N1 / US4-13 case on admin order paths | architect |
| R5 | LOW | spec US4-13 | Omits clone-to-quote | product-owner |
| R6 | LOW | plan, spec, tasks conflict note | 192 @ `53db5236f` touches `upgrading-an-instance.md` | architect + product-owner |
| L8 | LOW | spec Status line | Update to "analyze clean (round 3)" | product-owner |

## Round 4 — 2026-11-30 (Phase 11, T104 – T117; research R-22)

Analyzed `9465705aea` plus the owner answers of the same day (Q-S1 – Q-S4, spec.md *Session 2026-11-30*). Read: spec FR-059 / FR-061 / SC-005, plan.md § *Owner answers — Phase 11* and *Timing*, research R-11 / R-16 / R-21 / R-22, tasks T098 – T117 and the traceability tables, `contracts/events-and-errors.md` §1a. Code cross-checked read-only: `search/src/backend/index.ts` (per-product subscriptions, `reindexProducts` — the organisation-merge caller), `catalog/.../routes.public.ts` (hydration through `filterAvailable`).

**Verdict: analyze clean** — 0 CRITICAL, 0 HIGH, 0 MEDIUM, 2 LOW, both fixed in this round.

| ID | Severity | Location | Summary | Fix |
| --- | --- | --- | --- | --- |
| S1 | LOW | spec FR-061 / SC-005 vs tasks | The owner's MUST (an evicted product is never shown by search or type-ahead after commit) had no test; T106 only covered index contents before / after a pass | T106 extended (evicted product hidden before the pass, only facet counts may include it); traceability rows added; spec.md FR-061 / SC-005 carry the wording |
| S2 | LOW | plan.md, tasks.md preamble / Phase 11a | Still said Q-S2 blocks Phase 11 and Phase 11 waits | marked answered; T110 / T111 rows kept; Q-S4 note added to T115 |

Checked and consistent: R-11 (membership commits per batch) and R-16 (+33 / +51 ms accepted, in research) with R-21 (drop at commit) and R-22 (second drop after catch-up, event is a hint); TDD order (T104 → T108, T105 + T107 + T108 → T109, T110 → T111, T112 → T113, T114 → T117; T106 / T110 are failing tests before T111); owners named on every task; no dangling task or contract references; `organisation merge` in Q-S2 is `searchReindexPort.reindexProducts` (R-22 item 1, T110, T111) — no second writer remains. Open for the owner: none. Open for the architect: none (T117's fallback wording returns to the owner only if the catch-up misses).

## Round 5 — 2026-12-02 (Phases 9a / 9b re-planned; owner answers Q1 – Q4 and 9b-C1 – C3)

Analyzed `6e5cf928a4`, read-only for code. Read: spec.md FR-037 / FR-039 – FR-043 / FR-090 / FR-091 and *Session 2026-12-02*; plan.md § *Phases 9a / 9b — design*, blocks table; research R-6, R-23, R-24; tasks T080a – T093b, checkpoints 1, 2, 3a – 3c, the FR → test map; `contracts/ports.md` §2 / §6, `contracts/admin-api.md`, `contracts/events-and-errors.md` §1.

Owner answers recorded this round (spec.md *Session 2026-12-02*): **9b-C1** only the website rule is bypassed, window and audience still apply; **9b-C2** a customer's checkout of an operator-reordered cart does not keep a rule-excluded line (as today); **9b-C3** the buyer's `POST /cart/from-quote-request/:id` is not an accepted-quote conversion (as today), the conversion is `seedBasketFromApproved`. FR-090 and FR-091 amended; C1 – C3 marked resolved in plan.md, tasks.md and research.md (the tasks were already written to these answers, so no task scope changed).

**Verdict: analyze clean** — 0 CRITICAL, 0 HIGH, 0 MEDIUM, 6 LOW, all fixed in this round. Nothing is open for the human. Phases 9a-1, 9a-2 and 9b may start (9b after 9a-1, as the plan says).

| ID | Severity | Location | Summary | Fix |
| --- | --- | --- | --- | --- |
| V1 | LOW | spec FR-090 / FR-091 | "Absent for any other reason" did not list the publication window and the audience; C3 and C2 not stated | FR-090 / FR-091 and the edge-case and out-of-scope lines name window, audience, the accepted-quote conversion paths and the reorder / from-quote-request exclusions |
| V2 | LOW | spec R-6 wording; research R-6; contracts/events-and-errors.md §1; tasks T014 | Said every pricing-generation bump announces `price_lists.catalogue_prices_changed`; commit `fb8287a218` made the Organization merge step an exception (`announceCataloguePrices: false`: no event, no watermark move; a merge step publishes none, spec 192 R-13; audience and display-mode changes cannot move a catalogue price) | the four places carry the exception; `ports.md` `changeWatermark()` ("every write or status flip that emits the event") already agrees |
| V3 | LOW | research R-24 vs T090 | R-24 said T090 pins the seeding only; T090 also pins the customer's refusal at placement (needed so C2 has a test) | research aligned to T090 |
| V4 | LOW | T090 | 9b-C1 had a test only on the quote path (T089) and the catalog contract (T091a); no window / audience case on admin create, preview, clone-to-quote | case added to T090 |
| V5 | LOW | checkpoints 3a / 3b; FR → test map | US1-9, US1-13, US1-14, US1-20 (gated at checkpoint 2) and Q1 – Q4 / C1 – C3 had no accepting checkpoint or map row | added to 3a / 3b acceptance, T080 / T089 / T090 acceptance lines, and map rows |
| V6 | LOW | contracts/admin-api.md; research R-24 table; spec Status | Still "pending R-24 9b-C3" / "open question below" | marked resolved; Status line updated |

Coverage checked: FR-037 / FR-039 (T080a, T080, T081, T081a, T082, T087a); FR-040 – FR-043 (T083 (a) – (e), T084, T085 – T087a); Q1 (T083 share, T084 `share-command.ts` untouched); Q2 and Q4 (T083 (a) – (d), T084 unit cases); Q3 (T085 server flag on any agreed price, T086 screen hides once priced, distinct from `rfqCreate.line.priceMissing`); FR-090 / FR-091, C1 – C3 (T089, T090, T091, T091a, T092, T093, T093c). Contradictions: none left between spec, plan, tasks, research and contracts on C1 – C3 or on the event rule. Ambiguity: none material. Constitution fit: ports stay behind `productRuleGovernancePort` / the availability flag, no new module edge, TDD order (failing test before implementation in every task), changesets and docs tasks present. Scopes: 3a (line checks, backend; security on TM-15 and the `null` system scope) / 3b (+ designer; marker and screens) / 3c (security: no buyer path sets the flag, quote origin vouched, window and audience apply) match the block table; 9b is serial after 9a-1 (shared `orders/backend/routes.ts`), may run beside 9a-2 in its own checkout.

Not verified (out of scope for analyze): the code line citations in R-24 / T089 – T093 were not re-measured against `6e5cf928a4`; the architect measured them at design time.

## Round 6 — 2026-12-03 (block 9a-3: FR-095 – FR-103, US5, SC-010; owner decisions D1 – D15, P1 – P4)

Analyzed `2baf41e0f6` plus this round's spec amendment, read-only for code except to confirm cited facts. Read: spec.md *Session 2026-12-03* (D1 – D15, P1 – P4), FR-037 / FR-039 / FR-041 / FR-086 / FR-088 / FR-095 – FR-103, US5-1 – US5-13, SC-010, *Edge Cases*, *Dependencies*, *Out of Scope*; plan.md § *Block 9a-3 — design*, § *Open for the product owner*, the checkpoints table; research R-25 (decisions 1 – 8); tasks T118 – T134, checkpoints 3d-1, 3d-2, 9a-3c, the FR → test map; `contracts/admin-api.md` §4, `contracts/ports.md` §7; threat-model.md TM-17 – TM-19. Code confirmed: `backend/test/integration/auth/session-destroy-all-for-admin.test.ts` (an administrator's revocation takes the impersonations they started).

Owner answers recorded this round (spec.md *Session 2026-12-03*): **D11** refusal keys spelled with `_` (`product_visibility_restricted_api_key_create`, `…_impersonation_start`), envelope `403 FORBIDDEN`, `details = { reason, code }`; **D12** no organisation screen has an impersonation action — FR-102 covers the customer detail's "Impersonate" and any later entry; **D13** the D8 window is up to 30 days, kept and documented with the remedy; **D14** `audit_log:read` spelling; **D15** the architect's deviation (`customers` asks `admin_users`' `ImpersonationPort.assertMayStart` before its customer lookup, no `customers` → PVR edge) accepted. The plan's and tasks' `[NEEDS CLARIFICATION]` items are marked resolved.

**Verdict: analyze clean** — 0 CRITICAL, 0 HIGH, 0 MEDIUM, 5 LOW (text only, none gates a task). Nothing is open for the human; one product-owner clarification (A5) is confirmed at acceptance. Block 9a-3 (T118 – T134) may start.

| ID | Severity | Location | Summary | Owner of fix |
| --- | --- | --- | --- | --- |
| A1 | LOW | plan.md (§ OQ table, § accepted surfaces), tasks.md (T017/T021 notes near lines 156, 174), threat-model.md (TM-9, §3 note), contracts/admin-api.md (§1 header) | Still write `audit_logs:read`; the code and now the spec write `audit_log:read` (D14). The warning token `audit_logs_read` is a separate identifier and stays. | architect |
| A2 | LOW | contracts/admin-api.md §4 (the `details.code` bullet); research R-25 decision 5 and *Where the "Log in as customer" actions are* | Still say the token spelling and the organisation screens are "to be confirmed by the product owner"; resolved by D11 and D12. | architect |
| A3 | LOW | tasks.md FR → test map (FR-100, US5-13 rows) | US5-13 now also says deactivating the administrator or resetting their password ends the running session (D13's remedy). Covered by the existing `BT/integration/auth/session-destroy-all-for-admin.test.ts`; the map should cite it. | architect |
| A4 | LOW | tasks.md T132 (the D8 paragraph) | Says a role change does not end the session but not that signing out of the Admin UI does not either (D13, research R-25 decision 8). Add the sentence; the 30-day maximum already matches TM-18 and FR-100. | architect |
| A5 | LOW | spec FR-102 | The stale-screen fallback (a screen opened before the mapping shows the action enabled; the server refuses and the screen shows the FR-100 sentence) was built into the plan (R-25 decision 6, T129) without a spec line; added to FR-102 as a product-owner clarification consistent with D9 and FR-060, to be confirmed at acceptance. | product-owner (done) |

Coverage checked: FR-095 (T118 – T120; US5-7 with the module off for P3; US5-8 pin); FR-096 (T119 port half, T127 intake, T132); FR-097 (T127, T132); FR-098 (T122, T123; US5-1, US5-2, P2 byte-identical across bindings, list / revoke unchanged); FR-099 (T124, T125; US5-3 on both routes, P2 for unknown / malformed / deleted customers, admin session untouched); FR-100 (unrestricted kinds US5-4, module off / absent US5-5, next-request timing, en / pl texts, D7 US5-6, D8 / D13 US5-13); FR-101 (T133 upgrade note incl. the D1 list, P4 behaviour changes and the extra composer changes of the build, T134 minor changesets); FR-102 (T126 `/admin/me`, T128 – T130 incl. keyboard, screen reader, enabled while off, the direct-URL create form, the fallback); FR-103 / FR-086 (T131); SC-010 (T119, T122, T124, T129, T131); FR-088 2026-12-03 additions (T132). Every US5 scenario has a task.

Contradictions: none left between spec, plan, tasks, research, contracts and threat model on the envelope, the token spelling, the screens, the 30-day window, the P2 ordering (refusal after the route's permission, before any target lookup — R-25 decision 4, TM-17, TM-18, T122, T124) or the module-off behaviour. The `/admin/me` catch (R-25 decision 6) fails open only for the courtesy flag; the refusals never catch, which FR-102 ("a courtesy, not the control") allows. Constitution fit: the two new `degrades-without` edges (`api_keys`, `admin_users`) are non-binding; `customers` gains no edge (D15); TDD order holds (each implement task follows its failing tests, regression pins marked); changesets minor (D1); docs and upgrade note tasks present; no D6 content in docs, plan or threat model.

Not verified (out of scope for analyze): the code line citations of R-25 and T118 – T134 were not re-measured; the architect measured them at `920f022807`.

## Round 7 — 2026-12-04 (block 9b re-anchored after the master merge; block 9c; owner answers D18 – D21)

Analyzed `88b8cebfd0` plus this round's spec amendment, read-only for code except to confirm cited
facts. `.specify/scripts/bash/check-prerequisites.sh` refuses the branch name
(`feat/193-product-visibility-rules` is not `NNN-slug`), so the feature directory was taken directly:
`specs/202-product-visibility-rules/` (not `specs/193-admin-form-extensions/`, which shared the
number while this spec was numbered 193). The `before_analyze` / `after_analyze` hooks are optional commits; this round is committed
by hand.

Read: spec.md *Session 2026-12-03*, *Session 2026-12-04* (D16, D17) and this round's session,
FR-037 / FR-039 / FR-041 / FR-087 / FR-088 / FR-090 / FR-091 / FR-101 / FR-104, US4-10, US5,
*Edge Cases*, *Dependencies*, *Out of Scope*; plan.md § *Phases 9a / 9b — design*, § *Open for the
product owner* items 5 – 8, the blocks table, the TM-9 surfaces; research R-24 (correction note) and
R-26; tasks.md Phase 9b (T089 – T093b, checkpoint 3c) and Phase 9c (T135 – T138a, checkpoint 3e),
the FR → test map, the threat-model map; threat-model.md TM-20, TM-21; contracts/ports.md §1 and §6,
contracts/admin-api.md §3, contracts/events-and-errors.md §2; spec FR-038.
Code confirmed: `backend/test/integration/orders/order-command-port.place.test.ts` (its cases, none
quote-bound); `quick_order/src/backend/services/quick-order-build-service.ts` (`QuickOrderBuildOptions`
is not exported from the package, so T135a's new option is not composer-facing; the basket build
reports a line it cannot add per index today); `product_visibility_rules/src/backend/services/admin-visibility-scope.ts`
`checkLines` (an id with no catalogue price, a missing product included, is not visible;
`no_category` refuses every line); `backend/test/fixtures/error-code-routing/reference-ledgers.ts`
(`PRODUCT_NOT_IN_VISIBILITY_CATEGORY` routed to `product_visibility_rules`); `quick_order`
`routes.admin.ts` already declares a `422` response on the build.

Owner answers recorded this round (spec.md *Session 2026-12-04 — owner answers after the master
merge*):
- **D18** (item 5, A) — `orderCommandPort.place` is judged by who acts and the caller is the gate;
  an administrator without an impersonation is not checked, accepted and documented (FR-088 row,
  TM-20). The caller-rules follow-up is an open item outside this spec (tasks.md § *Open items
  outside this spec*).
- **D19** (item 6, A) — the admin quick order on behalf is fixed in this spec as block 9c: new
  FR-104 and US5-14 – US5-18; FR-037, FR-039, FR-041 point to it; FR-088 lists the import as
  narrowed and the build as refused per line; FR-101 adds the upgrade-note line and the module page; FR-038's exception clause names FR-104.
- **D20** (item 7) — the operator quote create's advisory warning stays; FR-091 says its list is
  closed.
- **D21** (item 8) — a line kept by FR-090 reads available in the cart, is judged on its minimums,
  and has no product link; FR-090 and US4-10 say so.
- **Product-owner clarification** (FR-104, to be confirmed at acceptance, as A5 in round 6): a build
  line naming a product or variant that does not exist is refused like a hidden one, so the refusal
  never tells the two apart. It follows from D1's order of answers (the category refusal comes
  before not-found answers for a restricted administrator) and FR-033, and it is what the existing
  port does (`checkLines`).

plan.md items 5 – 8 are marked answered, with the TM-9 rows for the quick-order import and build.

**Criterion**: "clean" means 0 CRITICAL and 0 HIGH, and no finding that needs an owner answer or
changes the production code a builder writes. MEDIUM and LOW findings below are test and text fixes
for the architect, to be folded in before the task they name is built.

### Block 9b (T089 – T093b, checkpoint 3c)

**Verdict: analyze clean** — 0 CRITICAL, 0 HIGH, 1 MEDIUM, 3 LOW. Block 9b may start once B1 is
folded into T089 / T093 (a test case and a sentence; no code change).

| ID | Severity | Location | Summary | Owner of fix |
| --- | --- | --- | --- | --- |
| B1 | MEDIUM | tasks.md T093 ("Placing a quote-bound basket through the port is the regression case in `BT/integration/orders/order-command-port.place.test.ts`, and it stays green"); T089 ("No other placement entry admits") | That file has no quote-bound case (its cases are a payer, the audit origin, validation and module-off; none names a quote), so "stays green" pins nothing. Placement admits by the **vouched** quote whichever entry places (ports.md §6), so a quote-bound basket placed through the port by its buyer is a checkout of that cart: FR-090 ("no step from conversion to the placed order MAY drop or refuse it") and D18 (the port is judged by who acts; a customer acts as the buyer) require the rule-excluded line to be **kept** when the quote vouches and refused when it does not. | architect: make it a new failing-first case (in T089's file or the port test) with that expected result; reword T089's bullet to "no other placement entry admits a line that is not bound to a vouched quote (a one-click working basket, an API-intake order)". |
| B2 | LOW | tasks.md T092 ("**Before building**: the product owner confirms … item 8"); T089 acceptance line | Item 8 is confirmed (D21). | architect: mark the precondition met; add D21 to T089's acceptance. |
| B3 | LOW | tasks.md T093b (FR-088 bullet: "Owner item 5 decides the row …"); FR → test map, FR-086 – FR-088 row | D18 decided the row: an administrator without an impersonation is not checked, accepted, because no shipped admin route places through the port and every administrator entry that chooses a basket's lines is checked (spec FR-088, 2026-12-04 addition). | architect: write the D18 row into T093b; add T093b (D18 row) to the map row. |
| B4 | LOW | research.md R-26 (intro: "Decisions 1 and 2 are recommendations awaiting the owner"; the decision 1 and 2 headings); threat-model.md header (lines 11 – 12), TM-20 ("recommended answer A pending"), TM-21 (title "[block, pending owner]", "recommended answer A pending"), §3 rows TM-20 ("a follow-up issue under answer A") and TM-21 ("gated on owner item 6"); plan.md § *Not changed, noted for the product owner* ("Owner item 7 below") | Stale "pending" text after D18 – D21. The TM-20 follow-up is now the open item in tasks.md § *Open items outside this spec*, not an issue. | architect |

Checked and consistent: R-24's correction note against T092 / T093 (one availability read in
`addItems`; the cart view as a caller; the vouch moved before the availability read in the
`order.place` Command's `write`); ports.md §6's caller list against T091a – T093c; the flag never on
`OrderPlaceOptions`, never forwarded by the port, never derived from `origin` or `minimums: 'warn'`
(T093, T093c, checkpoint 3c) against FR-104's last sentence (the quick-order build treats a
rule-excluded line as today); 9b-C1 – C3 unchanged; window, audience and channel status still refuse
(T089, T090, T091a). D20 needs no task: operator quote create's code is untouched and FR-091 now
pins today's behaviour. TDD order holds (T089, T090, T091a open failing). Constitution: II
(the placement option is internal), XIII (no new write or hook), XVII (module off ⇒ today: T089,
T090, T091a) — no conflict.

### Block 9c (T135 – T138a, checkpoint 3e)

**Verdict: analyze clean** — 0 CRITICAL, 0 HIGH, 2 MEDIUM, 5 LOW. With the owner's answer (D19)
and this spec amendment, **the 9c gate is met** (tasks.md Phase 9c: 1. owner answer, 2. spec
amendment, 3. clean analyze). C1 and C2 add failing-first cases to T135 / T136 and must be folded in
before T135 is built, and C5 before anyone reads the gate as open; C3, C4, C6 and C7 are text or
added cases. **The architect pass comes first**: B1 before T093; C1, C2 and C5 before T135.

| ID | Severity | Location | Summary | Owner of fix |
| --- | --- | --- | --- | --- |
| C1 | MEDIUM | tasks.md T135, T136 | FR-104 and US5-16 cover a **fail-closed** user (FR-023); T135 and T136 name only "a restricted administrator" with a category. No case pins that a fail-closed build refuses every line and a fail-closed import answers every row as an unknown SKU. | architect: add the fail-closed case to T135 (both targets) and T136. |
| C2 | MEDIUM | tasks.md T135; spec FR-104 (product-owner clarification) | A build line naming a product or variant that does not exist is refused like a hidden one for a restricted user (`422`, whole build), where today the basket build reports it per index and adds the rest. No case pins it, nor that an unrestricted user keeps today's per-line report. | architect: add both cases to T135 (both targets). |
| C3 | LOW | tasks.md Phase 9c header ("FR-037, FR-039, FR-041, FR-087, FR-088"; "None of FR-037, FR-039, FR-041 or FR-087 names this surface today"), T135 / T136 / T138a acceptance lines, checkpoint 3e ("accepts owner item 6 as built"), FR → test map | FR-104 and US5-14 – US5-18 are new and not cited. FR-087 is about other modules' entries (CMS, CRM and the like), not this surface. No map row lists T135 – T138a. | architect: cite FR-104 (and drop FR-087) in the header; T135 → US5-14, US5-15, US5-17, US5-18; T136 → US5-16, US5-17; checkpoint 3e accepts FR-104 and US5-14 – US5-18; add an FR-104 map row and add 9c tasks to the FR-037 / FR-039, FR-041, FR-088 and FR-101 rows. |
| C4 | LOW | tasks.md T135, T136 | US5-18 covers the buyer's own **import** as well as the build, also by an impersonating administrator. T135 tests the buyer's build; T136 states "the buyer's import never supplies it" as code only. | architect: add a buyer-import case (plain buyer and impersonating administrator) to T135's integration file. |
| C5 | LOW | tasks.md Phase 9c preamble ("**Gated — do not build until all three of these hold**"; "If the owner picks **B** … **C** …"); plan.md blocks table, 9c row ("gated on owner item 6, then the spec amendment and a clean analyze") | The gate is met (this round); the B / C branches are void. | architect: mark the gate met with a pointer to this round; drop or strike the B / C branches. |
| C7 | LOW | contracts/admin-api.md §3 (**Refusal**, "FR-037, FR-039, FR-041"); contracts/events-and-errors.md §2 (`PRODUCT_NOT_IN_VISIBILITY_CATEGORY` row, its list of entries) | Neither names the quick-order build as an entry that answers the refusal (FR-104). T136's narrowing uses the existing `adminProductVisibilityPort.filterVisible` (products and variants, `packages/contracts/src/product-visibility.ts:150`, wrapped by `createDegradingAdminProductVisibility`), so no contract change is needed. | architect: add the quick-order build to both lists. |
| C6 | LOW | tasks.md *Verification (9c)*; `backend/test/fixtures/error-code-routing/reference-ledgers.ts` (`PRODUCT_NOT_IN_VISIBILITY_CATEGORY` reason) | The verification list does not run T138a's component test. The ledger's reason lists the code's consumers (`orders`, `quote_requests`); `quick_order` becomes one. | architect: add `pnpm --filter admin exec vitest run test/modules/quick_order/QuickOrderOnBehalfPage.visibility-refusal.test.tsx`; have T135a or T138 add `quick_order` to the ledger reason (text only; the owner module is unchanged). |

Coverage (9c, amended spec): FR-104 build, basket target → T135 (US5-14), T135a, T138a; quote target
→ T135 (US5-15), T135a; import → T136 (US5-16); operator named, never inferred → T135a, checkpoint
3e; unrestricted / module off / all lines visible → T135, T136 (US5-17); buyer's paths → T135
(US5-18; import half C4); module degrades → T137 (FR-073, constitution XVII); FR-088 2026-12-04 rows
→ T138 (quick order), T093b (port, B3); FR-101 → T138 (upgrade note, module page, changeset);
FR-039 / FR-041 quick-order pointers → T135. `QuickOrderBuildOptions` is module-internal, so its new
required option is not a composer-facing break for FR-101. The `422` is already declared on the
build route, so no OpenAPI change is expected; the error code already exists (9a-1), so no new
translation. TDD order holds (T135, T136, T138a open failing). 9c's files are disjoint from 9b's
(spec *Dependencies*, plan blocks table).

Contradictions: FR-038 said other modules' product-id inputs are not narrowed or refused, with the
exceptions in FR-080 – FR-088; FR-104 is now added to that exception clause (fixed in the spec this
round). None left between spec, plan, tasks, research, contracts and threat model on D18 – D21 once
B4, C5 and C7 are applied (stale status text and missing list entries, not conflicting rules).
Ambiguity: none material. **For the owner (non-blocking, as A5 in round 6)**: confirm the FR-104
product-owner clarification that a build line naming a missing product is refused like a hidden
one; it is not one of the owner's four answers.

Not verified (out of scope for analyze): the code line citations of R-26, T089 – T093c and
T135 – T138a were not re-measured; the architect measured them at `f584b49da2`.

### Round 7 follow-up — 2026-12-04 (checkpoint 3e security review; consistency fix only)

The FR-104 import bullet and US5-16 said a row resolved to a hidden variant through attribute
columns answers "product not found". Beside D1, FR-033 and FR-005 that reveals a hidden variant,
because a combination no variant has answers `variant_not_resolved`. Spec (FR-104, US5-16, the D19
clarification) and tasks (T136, T138a) now say: a hidden product or variant SKU answers
`product_not_found`; attribute columns match visible variants only, so a hidden variant answers
`variant_not_resolved`, never makes a row ambiguous, and a product whose variants are all hidden
answers `variant_not_resolved` for every row. A clarification of D19, not a new owner decision. No
other analysis was run.
