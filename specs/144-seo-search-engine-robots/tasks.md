# Tasks: search engine robots (`specs/144-seo-search-engine-robots/`)

**Input**: `spec.md` (amended 2026-10-11), `plan.md`, `research.md`, `data-model.md`,
`contracts/crawler-policy.md`, `contracts/admin-surfaces.md`, `quickstart.md`.

**Organisation**: by the plan's six slices. Each slice is **one pull request**, shippable on its
own, branched off `origin/master`, with its own changeset. Tests are mandatory (Principle III):
inside every slice the failing-test task precedes the task that makes it pass.

## Format

`- [ ] T### [P?] [US?] description — file path(s) — **Test:** command`

- **[P]** — may run in parallel with its neighbours (different files, no dependency).
- **[US1…US4]** — the user story of `spec.md` the task serves; a task with none serves a
  requirement shared by all (FR-004, FR-008).
- **[OD1…OD5]** — the task rests on one of five owner decisions. **All five were ruled on
  2026-10-11, as recommended** (`spec.md` § *Owner rulings*, R6 – R10); the tags are kept so a
  task can be traced to its ruling. See the table below.
- **RED** marks a task whose deliverable is a failing test. Commit it failing, or at least run it
  and paste the failure into the pull request, before starting the task that turns it green.

## Dependency chain

```text
Slice 1 ──────────────────────────────┐ (alone: the demos can be set non-indexable)
Slice 2a ─────────────────────────────┤ independent of everything
Slice 2b ──► Slice 3 ──► Slice 4 ──► Slice 5
             (also needs 1's reader)   (5's preview needs 4; 5 without it needs only 3)
```

Slices 1, 2a and 2b can be built in parallel by different implementers. Slice 3 needs 2b merged
(a single-line field destroys line breaks) and 1 merged (it extends the reader slice 1 creates).

## The five owner decisions — ruled 2026-10-11

Owner, 2026-10-11 (translated from Polish): *"Do it with the recommendations."* Each row below is
therefore a **ruling**, recorded in `spec.md` § *Owner rulings* as R6 (OD1), R7 (OD2), R8 (OD3),
R9 (OD4) and R10 (OD5). The tasks are unchanged by it. The last column is kept as provenance: it
is what would have changed under the alternative, and no longer describes pending work.

| | Ruling | Tasks affected | The rejected alternative would have meant |
| --- | --- | --- | --- |
| **OD1** (plan D2) | The palette entry for the settings is offered to `settings:read` holders | T008, T013, T017 | Requiring `settings:write` cannot be declared on `/settings` — `check:action-route-permissions` would refuse it. The alternative is a new `settings` route that is itself gated by `settings:write` (for example a per-group route); that is a new task in slice 2a and T017's `targetRoute` changes to it. |
| **OD2** (plan D3) | The FR-033 warning is English-only on the platform modules screen; Polish only on the `seo.enabled` setting row | T017, T037 | A translatable module description on `packages/admin-shell/src/modules/platform/ModulesPage.tsx` is a platform-wide change and becomes its own feature; nothing in these tasks changes. |
| **OD3** (plan D4) | The four dropdown choices are the literal tokens, untranslated | T007, T008, T015, T037 | Translated option labels add: a third key family `settingLabels.<code>.option.<value>` to T034/T035, eight keys to T037, and the stored values become machine tokens (`noindex_nofollow` …) in T015/T017 and `contracts/admin-surfaces.md` §1. Decide **before slice 1 merges** — changing stored values afterwards needs `previousDefaultValues` and a data migration. |
| **OD4** | The *Default robots* row shows the `storefront-outdated` notice | T087, and one case of T085 | Drop T087 and that case. |
| **OD5** (spec A15) | `llms.txt` gets the same preview as `robots.txt` | T091, T092 | Drop T091 and T092; slice 5 no longer needs slice 4. |

## Before any slice

Every slice starts with `bash scripts/setup-worktree.sh` in a fresh worktree off `origin/master`
and `pnpm run build:packages`. After editing anything under `packages/`, rebuild that package
before running a backend, admin or storefront test — `tsc` reads sources through `paths`, the
test run reads `dist`, and a stale `dist` makes the two disagree.

**Tenant isolation (Principle XI), once for all slices**: the feature reads and writes no
organization-scoped data and adds no entity, so it owes no cross-tenant test.
`pnpm --filter backend exec tsx scripts/check-entity-tenant-classification.ts` must stay green
and unchanged; if it reports anything, something outside this design was added.

---

## Slice 1 — Default robots (US1, and the off state for it)

**Goal**: an operator sets *Default robots* per sales channel and every storefront response for
that channel carries it. **Independent test**: `quickstart.md` § *Slice 1*.
**Depends on**: nothing. **Second-agent review before "ready": yes** — the middleware runs on
every request and its matcher widens, so a defect is a storefront outage or a silently missing
`noindex`; a reviewer mutates the classification and the early return and re-runs the suite.

### Proofs of the inferred behaviours — do these first

Nothing in the plan was run against a built storefront. T001 – T004 are throwaway spikes on a
running storefront (`pnpm run dev:infra`, then `pnpm --filter storefront run build` and
`pnpm --filter storefront run start`, backend running). **Do not commit spike code.** Paste each
command and its output into the pull request description. Each names its fallback; applying a
fallback needs no return to the architect unless it says "stop".

- [x] T001 [US1] **Prove Next metadata replaces rather than merges `robots`** (taken from the
  brief, never verified). Temporarily add `robots: { index: false, follow: false }` to
  `storefront/app/layout.tsx`'s `metadata` export; fetch `/` and `/cart`.
  **Test:** `curl -s localhost:3000/ | grep -o '<meta name="robots"[^>]*>'` and the same for
  `/cart`. *Expected*: `/` shows the layout's value; `/cart` shows only its own page value.
  *If it merges instead* (`/cart` shows a restrictive combination): the design still holds and
  gets simpler — record it, keep the tasks as written (the extra tag is then redundant on such
  pages, never wrong). Revert the edit.
- [x] T002 [US1] **Prove I1** — a `<meta name="robots" content="noindex, nofollow">` element
  rendered as JSX by `storefront/app/layout.tsx`, outside the metadata API, reaches `<head>` and
  survives on a page that declares its own `robots`.
  **Test:** `curl -s localhost:3000/cart | grep -o '<meta name="robots"[^>]*>'` prints **two**
  tags; `curl -s localhost:3000/ | grep -c '<meta name="robots"'` prints `1`.
  *Fallback A* (tag missing or outside `<head>`): render it from a server component placed
  inside an explicit `<head>` element of the root layout; re-run. *Fallback B* (still not
  served): ship slice 1 with the response header only, record that User Story 1 scenario 2's
  "in the document" half is unmet, and **stop** to report — that is a spec deviation the
  architect has to carry to the owner.
- [x] T003 [US1] **Prove I2** — module-level state in the middleware persists across requests in
  the standalone server. Temporarily add a module-scope counter to `storefront/middleware.ts`
  and echo it as a response header.
  **Test:** `for i in 1 2 3; do curl -sI localhost:3000/ | grep -i x-spike; done` prints 1, 2, 3.
  *Fallback* (it resets): keep the 60 s freshness with `fetch(..., { next: { revalidate: 60 } })`
  in the middleware and hold the last-known value in `storefront/lib/seo/crawler-policy.ts` as
  imported by the Node runtime, passed to the middleware's caller through the layout instead —
  note in the pull request that FR-017's last-known value then applies to the tag and not to the
  header.
- [x] T004 [US1] **Prove I3** — widening the matcher costs nothing measurable. With the matcher
  temporarily changed to `'/((?!_next/static).*)'` and an immediate `NextResponse.next()` for
  non-document paths, time a public file before and after.
  **Test:** `for i in $(seq 50); do curl -s -o /dev/null -w '%{time_total}\n' localhost:3000/service-worker.js; done | sort -n | sed -n '25p;48p'`
  (median and p95), on both builds. Record both pairs. *Fallback* (p95 worse by more than 5 ms):
  narrow the matcher to an explicit alternation of indexable extensions
  (`png|jpg|jpeg|gif|svg|webp|ico|pdf|csv|txt|xml|webmanifest`) plus `/_next/image`, and say so
  in `contracts/crawler-policy.md` §6.

### Contract (Principle II)

- [x] T005 [US1] RED — schema tests for `storefrontRobotsPolicySchema` and
  `storefrontRobotsPolicyResponseSchema` (accepts the four combinations; rejects a missing key, a
  non-boolean, an extra stored token) — `packages/contracts/src/seo.test.ts` (new).
  **Test:** `pnpm --filter @endora-commerce/contracts exec vitest run src/seo.test.ts`
  *Deviation: an unknown member is **dropped**, not rejected — a storefront is usually older than its backend, and a strict schema would make the first additive change unreadable to every deployed storefront. `index` and `follow` must still be present booleans.*
- [x] T006 [US1] Add both schemas and their inferred types to `packages/contracts/src/seo.ts`
  per `contracts/crawler-policy.md` §1; re-export from `packages/contracts/src/index.ts` if the
  file's existing exports are listed there. **Test:** as T005, then
  `pnpm --filter @endora-commerce/contracts run build`

### Backend — `seo`

- [x] T007 [P] [US1] [OD3] RED — the token ↔ `{ index, follow }` mapping is total over the four values
  and maps an unknown token to `{ index: true, follow: true }` —
  `packages/modules/seo/src/backend/services/robots-policy.test.ts` (new).
  **Test:** `pnpm --filter @endora-commerce/mod-seo exec vitest run src/backend/services/robots-policy.test.ts`
  *Deviation: an unknown stored token **throws** (`UnknownRobotsTokenError`, the endpoint answers `500`) instead of mapping to `{ index: true, follow: true }` — a permissive `200` is definitive and would withdraw a storefront's last-known `noindex`.*
- [x] T008 [P] [US1] [OD1] [OD3] RED — the manifest declares `seo.default_robots` (group `seo`, `string`, the
  four `enumOptions`, default `INDEX, FOLLOW`, not `hidden`, no `salesChannelCodes`) and two
  actions with the ids, routes and codes of `contracts/admin-surfaces.md` §5 —
  `packages/modules/seo/src/manifest.test.ts` (new).
  **Test:** `pnpm --filter @endora-commerce/mod-seo exec vitest run src/manifest.test.ts`
  *Deviation: the file is `packages/modules/seo/src/backend/manifest.test.ts` — `manifests:generate` refuses any sibling of `src/manifest.ts` (precedent: `packages/modules/crm/src/backend/manifest.test.ts`).*
- [x] T009 [US1] RED — contract test for `GET /api/v1/storefront/seo/robots-policy`: `200` and
  the schema for each of the four stored values; `Cache-Control: no-store`; no authentication
  required — `backend/test/contract/seo/robots-policy.contract.test.ts` (new).
  **Test:** `pnpm --filter backend exec vitest run test/contract/seo/robots-policy.contract.test.ts`
- [x] T010 [US1] RED — **channel isolation** (Principle XII): with channel A set to
  `NOINDEX, NOFOLLOW` and channel B left at the default, a request with `X-Sales-Channel: A`
  answers `{false,false}` and one with `B` answers `{true,true}`; a request naming **no** channel
  answers the system-default channel's value and never an aggregate; a channel value overrides
  the all-channels value and resetting it restores inheritance —
  `backend/test/integration/seo/robots-policy-channel-scope.test.ts` (new).
  **Test:** `pnpm --filter backend exec vitest run test/integration/seo/robots-policy-channel-scope.test.ts`
- [x] T011 [US4] RED — **off state**: extend `backend/test/integration/seo/off-state.test.ts` so
  that, deactivated-while-platform-available, `GET /api/v1/storefront/seo/robots-policy` answers
  `503` `MODULE_DISABLED`; `seo.default_robots` is reported `editable: false` and a write to it
  is refused; the stored value survives; and after reactivation the endpoint answers the stored
  value. **Test:** `pnpm --filter backend exec vitest run test/integration/seo/off-state.test.ts`
- [x] T012 [US1] RED — FR-007: a `PUT` of `seo.default_robots` by an admin without
  `settings:write` is refused, a value outside the list is refused, and an accepted write leaves
  one audit entry carrying the before and after values —
  `backend/test/integration/seo/default-robots-write.test.ts` (new).
  **Test:** `pnpm --filter backend exec vitest run test/integration/seo/default-robots-write.test.ts`
  *Deviation: the audit assertion is narrowed to what the settings store records — one entry per accepted write with who, when and the value **written**. It records no `stateBefore` for a value write, for any setting; FR-007's "value before" is a separate change to the `settings` module.*
- [x] T013 [US1] [OD1] RED — update the palette expectation from `{ module: 'seo', actions: [] }`
  to the two actions, present while on and absent while off —
  `backend/test/integration/_admin_surfaces/batch-eight-palette-off-state.test.ts` (line 62 and
  the comment at line 37 that says `seo` declares none).
  **Test:** `pnpm --filter backend exec vitest run test/integration/_admin_surfaces/batch-eight-palette-off-state.test.ts`
- [x] T014 [US1] Implement the mapping — `packages/modules/seo/src/backend/services/robots-policy.ts`
  (new). **Test:** T007's command.
- [x] T015 [US1] [OD3] Declare `seo.default_robots` in `packages/modules/seo/src/manifest.ts`.
  **Test:** T008's command (the setting half).
- [x] T016 [US1] Register `GET /api/v1/storefront/seo/robots-policy` inside the existing
  `registerSeoRoutes` — `packages/modules/seo/src/backend/routes.ts`; resolve the channel with
  `getResolvedChannel(request)` and read the setting through the `settingsReadPort` the module
  already resolves (`packages/modules/seo/src/backend/index.ts`: pass it into the route deps).
  No per-handler presence check. **Test:** T009, T010, T011, T012.
- [x] T017 [US1] [OD1] [OD2] Declare the two `actions` in
  `packages/modules/seo/src/manifest.ts`; add the FR-033 sentence to the module `description`
  and to the `seo.enabled` setting's `description`; add the action keys to
  `packages/modules/seo/i18n/en.json` and `pl.json` (flat). **Test:** T008, T013, and
  `pnpm --filter backend exec vitest run test/unit/_i18n/registered-bundles-shape.test.ts`

### Storefront

Pure decisions live in `storefront/lib/seo/` and are unit-tested; `middleware.ts` stays thin, as
`gateDecision` in `storefront/lib/service-unavailable.ts` already is.

- [x] T018 [P] [US1] RED — the directive function: `null`, unknown and `{true,true}` → no
  header and no tag; the other three → the exact strings of `contracts/crawler-policy.md` §6 —
  `storefront/test/seo/robots-directive.test.ts` (new).
  **Test:** `pnpm --filter storefront exec vitest run test/seo/robots-directive.test.ts`
- [x] T019 [P] [US1] [US4] RED — the reader, with an injected `fetch` and clock:
  - `200` → value, fresh for 60 s, no second request inside the window;
  - stale → one refetch; on success the value is replaced;
  - `503` with `error.code: 'MODULE_DISABLED'` → **none**, cached, and it **replaces** an
    earlier last-known value (off-state, FR-030);
  - `404` → **none** (FR-031);
  - timeout, network error, `500`, a body failing the schema → the last-known value of any age;
    with no last-known value → `'unknown'` (FR-017);
  - while failing, at most one refetch per 5 s;
  - **channel isolation**: the cache is keyed by channel code — a value read for channel A is
    never returned for channel B, nor for a request naming no channel;
  - the request carries `X-Sales-Channel` when a channel is named and omits it otherwise —
  `storefront/test/seo/crawler-policy.test.ts` (new).
  **Test:** `pnpm --filter storefront exec vitest run test/seo/crawler-policy.test.ts`
- [x] T020 [P] [US1] RED — path classification: `isDocumentPath` is `false` for `/robots.txt`,
  `/sitemap.xml`, `/manifest.webmanifest`, `/_next/image`, `/icons/x.png`, `/service-worker.js`,
  and `true` for `/`, `/p/x`, `/cart`; every path today's matcher treats as a document is still
  one (derive the cases from the current `config.matcher` regex, do not restate it); and
  the request-header decision always **deletes** `x-robots-default` when there is no restrictive
  policy (a client-supplied value never survives) — `storefront/test/seo/middleware-robots.test.ts`
  (new). **Test:** `pnpm --filter storefront exec vitest run test/seo/middleware-robots.test.ts`
- [x] T021 [P] [US1] RED — FR-035: the root layout declares no `robots` through the metadata API
  (parse `storefront/app/layout.tsx` with the TypeScript compiler API, as
  `storefront/test/seo/route-declarations.test.ts` reads sources) —
  `storefront/test/seo/layout-robots.test.ts` (new).
  **Test:** `pnpm --filter storefront exec vitest run test/seo/layout-robots.test.ts`
- [x] T022 [US1] Implement `storefront/lib/seo/robots-directive.ts` (new). **Test:** T018.
- [x] T023 [US1] Implement `storefront/lib/seo/crawler-policy.ts` (new) — the reader for
  `robots-policy`, module-scope cache, classification per `contracts/crawler-policy.md` §3 (or
  T003's fallback). Validate the body with `storefrontRobotsPolicyResponseSchema`. **Test:** T019.
  *Deviation: the body is checked by a hand-written guard (`isRobotsPolicyResponse`) held to the schema by a unit test, not by the schema itself — that keeps Zod out of the middleware bundle (62.4 kB → 36.6 kB). A request holding a known value waits at most 150 ms for a refresh; only a cold start waits for the read.*
- [x] T024 [US1] `storefront/middleware.ts`: widen `config.matcher` (or T004's fallback); branch
  first on non-document paths (header only, then return — no reachability probe, no `x-pathname`,
  no rewrite); for documents resolve the policy, set or delete `x-robots-default` on the
  forwarded request headers, set `X-Robots-Tag` on the response including the `503` rewrite.
  **Test:** T020, plus `pnpm --filter storefront exec vitest run test/service-unavailable.test.tsx`
  (the existing gate must be unchanged).
- [x] T025 [US1] `storefront/app/layout.tsx`: read `x-robots-default` through the `headers()`
  call it already makes and render the extra `<meta name="robots">` in the form T002 proved; do
  not touch the `metadata` export. **Test:** T021, then the served proof of T026.
- [x] T026 [US1] [US4] Served proof on a built storefront — the eight `curl` lines of
  `quickstart.md` § *Slice 1*, the per-channel step, the reset step, the FR-017 step, and the
  off-state paragraph. Paste the output into the pull request. **This is the only evidence of the
  served behaviour**: GitHub's workflows do not run the storefront conformance job
  (`grep -n conformance .github/workflows/*.yml` is empty).
- [x] T027 [P] [US1] Add the same assertions as a committed instrument for whoever runs the
  conformance job — `storefront/test/conformance/robots-directive.spec.ts` (new), reading the
  policy endpoint first and asserting the header and tags on `/`, `/cart`, `/sitemap.xml`.
  **Test:** `STOREFRONT_URL=http://127.0.0.1:3000 pnpm --filter storefront run conformance -- robots-directive`

### Documentation and release

- [x] T028 [US1] `packages/modules/seo/docs/seo.md`: a *Search engine robots* section for the
  default (what it does, that it only restricts, why `robots.txt` stays open, the off state, how
  long search engines take, the two limits FR-037 names — backend-served media, and the
  cold-start window); correct the stale route table (the admin sitemap routes carry
  `:channelCode`). No relative link to another module's page or to the site's own tree.
  Then the Polish files `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/seo.md` and
  `…/module-reference/seo.md` per `docs/docs/contributing/documentation-i18n.md`.
  **Test:** `pnpm --filter backend run check:module-docs && pnpm --filter backend run check:docs-translations`
- [x] T029 [US1] `pnpm --filter backend run composer:generate`; commit every artefact it changes
  (the manifest index, the docs artefacts). **Test:** `pnpm --filter backend run overlay:check`
- [x] T030 [US1] Changeset, `minor`, written for a consumer: the new setting, the new endpoint
  and its schema names, the reference storefront's new header and matcher, and the one thing an
  earlier-scaffolded instance must copy (`middleware.ts`, `app/layout.tsx`,
  `lib/seo/crawler-policy.ts`, `lib/seo/robots-directive.ts`). **Test:**
  `pnpm --filter backend run check:release-intent -- --since origin/master`
- [x] T031 [US1] Run the slice verification list below; fix what it finds.

### Slice 1 — verification before "ready"

```bash
pnpm run build:packages
pnpm -r run typecheck && pnpm -r run lint
pnpm run check:naming && pnpm run check:language
pnpm --filter backend exec tsx scripts/check-channel-resolution.ts --enforce
pnpm --filter backend exec tsx scripts/check-entity-tenant-classification.ts
pnpm --filter backend run check:module-boundary
pnpm --filter backend run check:port-dependencies
pnpm --filter backend run check:action-route-permissions
pnpm --filter backend run check:off-state-coverage
pnpm --filter backend run check:storefront-indexability      # must be unchanged: no page.tsx touched
pnpm --filter backend run check:rsc-discipline
pnpm --filter backend run check:env-inputs                   # no new environment input is expected
pnpm --filter backend run check:bundle-pairing
pnpm --filter backend run check:default-language-prose
pnpm --filter backend run check:error-translations
pnpm --filter backend run check:module-docs && pnpm --filter backend run check:docs-translations
pnpm --filter backend run check:doc-snippets
pnpm --filter backend run check:nul-bytes
pnpm --filter backend run check:platform-surface
pnpm --filter backend run overlay:check && pnpm --filter backend run manifests:check
pnpm --filter backend run check:release-intent -- --since origin/master
pnpm --filter backend exec vitest run test/contract/seo test/integration/seo \
  test/integration/_admin_surfaces/batch-eight-palette-off-state.test.ts \
  test/contract/admin_users/permission-inventory.test.ts \
  test/unit/_i18n/registered-bundles-shape.test.ts \
  test/unit/scripts/read-size-drift.test.ts
pnpm --filter '!backend' run test
git diff --stat origin/master -- 'storefront/app/**/page.tsx'   # must print nothing
```

- **Generated artefacts to commit**: whatever `composer:generate` changes.
- **Read sizes**: adding files moves the whole-repository walks by a handful. Per
  `specs/conventions/check-estate.md` § *When a read size is re-recorded*, leave the record alone
  unless `read-size-drift.test.ts` is **red**; if it is, read § *Measuring a read size* first and
  re-measure on a pristine clone — never compute from a delta, never widen a band.
- **Not gated by the pull request**: `test:backend` contract and integration suites beyond the
  files named above. The files named above are the ones this slice can redden; run them.

**Checkpoint**: slice 1 merged and released ⇒ both demos can be set non-indexable (an operational
step outside these tasks; `demo-pro` also needs the paid repository's storefront copy updated —
`research.md` R11).

---

## Slice 2a — Setting names from the owner's bundle (FR-008)

**Goal**: the Settings screen shows a setting's name and description in the administrator's
language when its owner ships the keys, and the declared string otherwise. **Depends on**:
nothing. **Second-agent review: no** — presentation only, with a fallback to today's behaviour.

`@endora-commerce/mod-settings` has no test script and no co-located tests
(`packages/modules/settings/package.json`), so its admin tests live in `admin/test/modules/settings/`,
where `admin/test/modules/admin_users/permission-label.test.ts` sets the precedent.

*Ticked on 2026-10-12 with slice 5, as bookkeeping: the slice merged as pull request #263 and its
boxes were left open. The boxes record that the slice is merged, not a re-verification of each
task — with one exception, T036 / T037, which were found short and are completed in slice 5 (see
their notes).*

- [x] T032 RED — **prove I4 and specify the resolver**: given a merged bundle carrying
  `settingLabels.seo.default_robots.name` under scope `seo`, the resolver returns the Polish
  string for `pl`, the English one for `pl` when only `en` has it, and the DTO's `name` when
  neither has it; same for `.description` and for `settingGroups.<code>.name`; a `null`
  description stays `null` — `admin/test/modules/settings/setting-label.test.ts` (new).
  **Test:** `pnpm --filter admin exec vitest run test/modules/settings/setting-label.test.ts`.
  *Fallback for I4* (the module's keys are not under a scope equal to its id): find the scope by
  scanning, exactly as `scopeCarrying` does in
  `packages/modules/admin_users/src/admin/permission-label.ts`; the test's expectations do not
  change.
- [x] T033 RED — the row editor and the group heading render the resolved strings —
  `admin/test/modules/settings/setting-row-labels.test.tsx` (new).
  **Test:** `pnpm --filter admin exec vitest run test/modules/settings/setting-row-labels.test.tsx`
- [x] T034 Implement `packages/modules/settings/src/admin/components/setting-label.ts` (new),
  after `permission-label.ts`. **Test:** T032.
- [x] T035 Use it at the three call sites — `packages/modules/settings/src/admin/components/SettingRowEditor.tsx`
  (name, line 111; description, line 175) and
  `packages/modules/settings/src/admin/pages/SettingsPage.tsx` (group name, line 475; re-locate
  by content, the line numbers are of `ca1e265a1`). **Test:** T033.
- [x] T036 [P] RED — `seo`'s bundles carry `settingGroups.seo.name` and `settingLabels.*` name
  and description keys for every setting the manifest declares, in both languages — extend
  `packages/modules/seo/src/backend/manifest.test.ts` (created in slice 1; create it here if slice 1 has
  not merged). **Test:** `pnpm --filter @endora-commerce/mod-seo exec vitest run src/backend/manifest.test.ts`
- [x] T037 [OD2] [OD3] Add those keys to `packages/modules/seo/i18n/en.json` and `pl.json` for
  the settings that exist on `origin/master` at the time (always `seo.enabled`;
  `seo.default_robots` once slice 1 has merged). The descriptions state the consequences FR-008
  and FR-033 require. **Test:** T036, `pnpm --filter backend run check:bundle-pairing`
  *T036 / T037 were short of their own text until slice 5: the bundles carried the `settingLabels.*` keys of the three feature settings and neither `settingGroups.seo.name` nor `settingLabels.seo.enabled.name|description`. Slice 5 adds the three keys in both languages, and `manifest.test.ts` now derives the expected keys from the manifest — every declared setting and group — rather than from a list. The Polish description of `seo.enabled` therefore exists; **it is still not what the Settings screen shows on that row** (`ActivationPointerRow`, a fixed sentence), so FR-033's second half stays partly met — see the T101 table.*
- [x] T038 [P] Document the convention for module authors in
  `packages/modules/settings/docs/` (the page that describes declaring settings) and its Polish
  counterpart under `docs/i18n/pl/`. **Test:** `pnpm --filter backend run check:module-docs && pnpm --filter backend run check:docs-translations`
- [x] T039 Changeset, `minor`: "a setting's name and description resolve from
  `settingLabels.<code>.name|description` and `settingGroups.<code>.name` in its owner module's
  bundle; the declared string is the fallback". **Test:** `pnpm --filter backend run check:release-intent -- --since origin/master`
- [x] T040 Slice verification: the Slice 1 list, minus the storefront and channel lines, plus
  `pnpm --filter backend run i18n:hardcoded` (a hard-coded string added to the admin fails it;
  never raise a baseline number).

**Channel / off-state tests owed**: none — no channel-scoped read, no gated surface.

---

## Slice 2b — Multi-line text settings (FR-004)

**Goal**: a `string` setting declared `multiline: true` is edited in a multi-line field that
preserves line breaks. **Depends on**: nothing. **Second-agent review before "ready": yes** — it
carries a migration on a platform table every instance has; the reviewer runs the migration on a
populated database, runs the whole `test/integration/settings` tree, and checks the migration is
registered.

*Ticked on 2026-10-12 with slice 5, as bookkeeping: the slice merged as pull request #264 and its
boxes were left open. The boxes record that the slice is merged, not a re-verification of each
task.*

- [x] T041 RED — `SettingManifestEntrySchema` accepts `multiline: true` on a `string` setting;
  refuses it on any other `valueType` and together with `enumOptions`; `SettingDtoSchema` accepts
  the field and its absence — `packages/contracts/src/settings.test.ts` (new).
  **Test:** `pnpm --filter @endora-commerce/contracts exec vitest run src/settings.test.ts`
- [x] T042 Add the field and the refinement to `packages/contracts/src/settings.ts`
  (`SettingManifestEntrySchema`, `SettingDtoSchema`) per `contracts/admin-surfaces.md` §2.1.
  **Test:** T041, then `pnpm --filter @endora-commerce/contracts run build`
- [x] T043 RED — a manifest declaring a multi-line setting produces a row with `multiline = true`
  at boot; removing the flag and booting again sets it back to `false`; an untouched manifest
  yields `false` — extend `backend/test/integration/settings/boot-time-sync.test.ts`.
  **Test:** `pnpm --filter backend exec vitest run test/integration/settings/boot-time-sync.test.ts`
- [x] T044 RED — the admin settings list and detail responses carry `multiline` — extend
  `backend/test/contract/settings/admin-list-and-detail.contract.test.ts`.
  **Test:** `pnpm --filter backend exec vitest run test/contract/settings/admin-list-and-detail.contract.test.ts`
- [x] T045 Scaffold the migration — `pnpm --filter backend run migration:new -- --module core`
  (read `specs/conventions/module-migrations.md` first; **do not choose a number or a
  timestamp**). Body: `alter table "settings" add column "multiline" boolean not null default
  false;` and the matching `down`. It lands in `packages/platform/src/migrations/`.
  **Test:** `pnpm --filter backend exec vitest run test/integration/settings/migration.test.ts`
- [x] T046 `pnpm --filter backend run composer:generate`; commit the migration registry it
  regenerates — an unregistered migration does not run and nothing reports it.
  **Test:** `pnpm --filter backend run overlay:check`
- [x] T047 `packages/platform/src/kernel/settings/setting.entity.ts` (property and
  `OptionalProps`), `packages/platform/src/kernel/settings/manifest-reconciler.ts` (beside the
  `hidden` sync, both the update and the create branch). **Test:** T043.
- [x] T048 `packages/modules/settings/src/backend/routes.admin.ts` — `serializeSetting` emits
  `multiline`. **Test:** T044.
- [x] T049 RED — the row editor renders a `<textarea>` for a multi-line setting, a single-line
  input otherwise; a three-line value round-trips through edit and save unchanged; read-only and
  reset behave as for other rows — `admin/test/modules/settings/setting-row-multiline.test.tsx`
  (new). **Test:** `pnpm --filter admin exec vitest run test/modules/settings/setting-row-multiline.test.tsx`
- [x] T050 `packages/modules/settings/src/admin/components/SettingRowEditor.tsx` — pass
  `setting.multiline` to `renderInput` and add the branch. **Test:** T049.
- [x] T051 [P] Document `multiline` for module authors in `packages/modules/settings/docs/` and
  the Polish counterpart. **Test:** `pnpm --filter backend run check:module-docs && pnpm --filter backend run check:docs-translations`
- [x] T052 Changeset, `minor`: "`multiline: true` on a `string` setting declaration; a new
  `settings.multiline` column; `SettingDto.multiline`". **Test:**
  `pnpm --filter backend run check:release-intent -- --since origin/master`
- [x] T053 Slice verification: the Slice 1 list minus the storefront lines, plus
  `pnpm --filter backend exec vitest run test/integration/settings test/contract/settings`,
  `pnpm --filter backend run check:kernel-boundary`, `pnpm --filter backend run check:lock-claims`,
  and a migration run on a database that already holds settings rows. **Never run `db:fresh`,
  `db:reset` or a `module:*` command unprefixed — they read `backend/.env` and act on the dev
  database.**

**Channel / off-state tests owed**: none.

---

## Slice 3 — Custom `robots.txt` instructions (US2 without the preview)

**Goal**: the operator's text is appended to the system-generated rules in the channel's
`robots.txt`; reset removes it. **Independent test**: `quickstart.md` § *Slice 3*.
**Depends on**: slice 2b (merged) and slice 1 (merged). **Second-agent review before "ready":
yes** — it deletes a file other files import, replaces a public file every crawler reads with a
handler that can answer `503`, and may add a lifecycle edge to `seo`.

### Contract

- [x] T054 [US2] RED — `composeCrawlerFile(base, extra)`: empty and whitespace-only `extra`
  return `base` byte for byte; otherwise one trailing line break on `base`, one blank line,
  `extra` untouched, one trailing line break; CRLF in `extra` is preserved; and
  `storefrontCrawlerFilesSchema` / its response schema — extend `packages/contracts/src/seo.test.ts`.
  **Test:** `pnpm --filter @endora-commerce/contracts exec vitest run src/seo.test.ts`
  *Deviation: `CRLF` in `extra` is **not** preserved. Every line break (`LF`, `CRLF`, a lone `CR`) is served as `LF`, and trailing line breaks become exactly one — the definition of "verbatim" stated at `composeCrawlerFile` and in `contracts/crawler-policy.md` §4. A browser's text field sends `LF` and the settings API stores what it is sent, so otherwise one file could carry two conventions. The response schemas tolerate unknown members, as slice 1's do.*
  *After review: one byte order mark at the very start of `extra` is not served either (a third exception to "verbatim"), and the trailing line breaks are trimmed by a linear loop — `/\n+$/` took 4.5 s on 64 KiB of line breaks not at the end, on a function the storefront runs per request.*
- [x] T055 [US2] Implement both in `packages/contracts/src/seo.ts` per
  `contracts/crawler-policy.md` §2 and §4. **Test:** T054, then build the package.
  *Also exports `CRAWLER_TEXT_MAX_BYTES` (65 536) and `ERROR_CODES.SEO_CRAWLER_TEXT_TOO_LARGE`. The schema bounds each text at that many **characters** — the looser test, and one a consumer can make without encoding the text.*

### Backend — `seo`

- [x] T056 [P] [US2] RED — the validator accepts 65 536 bytes of UTF-8 and refuses 65 537
  (measure bytes, not characters: include a multi-byte case), answering `400` with
  `SEO_CRAWLER_TEXT_TOO_LARGE` and a message naming the limit; it answers for exactly
  `seo.robots_txt_custom` (and `seo.llms_txt_additional` once declared) —
  `packages/modules/seo/src/backend/services/crawler-text-validator.test.ts` (new).
  **Test:** `pnpm --filter @endora-commerce/mod-seo exec vitest run src/backend/services/crawler-text-validator.test.ts`
  *Deviation: the validator measures `proposedValue`, a member added to `SettingWriteValidationInput` in this slice (`packages/contracts/src/settings.ts`; `settings-admin.service.ts` supplies it; `backend/test/integration/settings/write-validators.test.ts` holds it). The channel projection the plan assumed is not enough: an all-channels write reaches no channel that has a row of its own, so on an instance where every channel has one — any single-channel instance whose operator once saved "for this channel" — the proposed text is in no channel's projection and a text of any size was stored unmeasured.*
- [x] T057 [US2] RED — contract test for `GET /api/v1/storefront/seo/crawler-files`: schema,
  `no-store`, text returned exactly as stored including line breaks —
  `backend/test/contract/seo/crawler-files.contract.test.ts` (new).
  **Test:** `pnpm --filter backend exec vitest run test/contract/seo/crawler-files.contract.test.ts`
  *By analogy with slice 1: a stored value that cannot be served — a robots token outside the four, a text over the limit, a text that is not a string — is a `500`, never an empty text at `200`.*
- [x] T058 [US2] RED — **channel isolation**: channel A's custom text is returned for A and
  **never** for B or for a request naming no channel; A inherits the all-channels text when it
  has none of its own; resetting A restores inheritance; an over-limit write is refused and the
  previous value stays — `backend/test/integration/seo/crawler-files-channel-scope.test.ts` (new).
  **Test:** `pnpm --filter backend exec vitest run test/integration/seo/crawler-files-channel-scope.test.ts`
  *Adds the case the T056 deviation exists for: an over-limit all-channels write while every channel has its own value.*
- [x] T059 [US4] RED — **off state**: extend `backend/test/integration/seo/off-state.test.ts`:
  the `crawler-files` route answers `503` `MODULE_DISABLED`, `seo.robots_txt_custom` is
  `editable: false`, the stored text survives and is served again after reactivation.
  **Test:** `pnpm --filter backend exec vitest run test/integration/seo/off-state.test.ts`
- [x] T060 [US2] Declare `seo.robots_txt_custom` (`multiline: true`, default `''`) in
  `packages/modules/seo/src/manifest.ts`; add its `settingLabels.*` keys to both bundles; extend
  `packages/modules/seo/src/backend/manifest.test.ts`. **Test:**
  `pnpm --filter @endora-commerce/mod-seo exec vitest run src/backend/manifest.test.ts`
  *The manifest also declares `errorCodes: [{ code: 'SEO_CRAWLER_TEXT_TOO_LARGE' }]` (T062).*
- [x] T061 [US2] `packages/modules/seo/src/backend/services/crawler-files.service.ts` (new) and
  the route in `packages/modules/seo/src/backend/routes.ts`. `shop.name` is read through the
  settings read port (find the code in `packages/modules/settings/src/backend/services/shop-info-resolver.ts`;
  do not call that module's route or import its resolver). **Test:** T057, T058, T059.
  *A function, `resolveCrawlerFiles(settings, salesChannelId)`, rather than a class — it holds no state. `llmsTxtAdditional` is the constant `''` until slice 5 declares its setting. `shop.name` degrades to `''`; every other unreadable value throws.*
- [x] T062 [US2] `packages/modules/seo/src/backend/services/crawler-text-validator.ts` (new);
  register it from a **contribution** `ctx.onBoot` hook in
  `packages/modules/seo/src/backend/index.ts`, resolving `settingWriteValidatorRegistry` with
  `lazyPort`, exactly as `packages/modules/invoices/src/backend/index.ts` does (~line 443). The
  hook must **not** probe presence. Register the error code and its `en` / `pl` sentences the way
  the `settings` manifest registers `SETTING_VALUE_SHAPE_MISMATCH`. **Test:** T056, T058, and
  `pnpm --filter backend run check:error-translations`
  *The code is a member of `ERROR_CODES` (`check:error-translations` P3 requires it for a module in this repository) and carries a `MINTED_ERROR_CODES` entry and a roster line in `backend/test/unit/_i18n/error-code-migration-progress.test.ts`.*
- [x] T063 [US2] Run `pnpm --filter backend run check:port-dependencies` and
  `pnpm --filter backend run check:entry-presence`. *Expected*: the first asks for `'settings'`
  in `seo`'s manifest `dependencies` (as `invoices` declares it) — add it, with a one-line reason
  comment; the second asks for a `BOOT_HOOKS_WITHOUT_PRESENCE` entry for the contribution hook —
  add it with the reason "contributes an inert validator; the registry filters by contributor".
  If either asks for anything else, stop and report. **Test:** both checks green.
  *Premise wrong on both counts — neither check asks for anything, so **neither change was made**. `check:port-dependencies` lists `seo → settingWriteValidatorRegistry [settings]` and reports no violation: the rule is the **transitive** `dependencies` closure, and `settings` is already in `seo`'s through `auth`/`catalog`/`cms`. `check:entry-presence` does not see the hook (it awaits nothing; `invoices`' identical hook is not ledgered either), and `BOOT_HOOKS_WITHOUT_PRESENCE` is two-way, so an entry would be stale. No new lifecycle edge: what an operator can switch off is unchanged.*

### Storefront

- [x] T064 [P] [US2] RED — fixture equivalence (FR-011, FR-019): the text rendered from the
  moved rules equals, line for line, the text Next produced from `MetadataRoute.Robots` before
  this change. Capture the fixture **before** deleting anything:
  `curl -s localhost:3000/robots.txt > storefront/test/seo/__fixtures__/robots-before.txt` on a
  storefront built from `origin/master` with `NEXT_PUBLIC_SITE_URL=http://localhost:3000` —
  `storefront/test/seo/robots-system-rules.test.ts` (new).
  **Test:** `pnpm --filter storefront exec vitest run test/seo/robots-system-rules.test.ts`
  *The fixture was captured with `curl` from a storefront built from `origin/master` (`333ac74d6`) and is byte-identical to that build's prerendered `.next/server/app/robots.txt.body`.*
- [x] T065 [P] [US2] RED — the handler: no custom text → the fixture, `200`, `text/plain;
  charset=utf-8`, `Cache-Control: public, max-age=60`, `X-Endora-Crawler-Files: 1`; custom text →
  `composeCrawlerFile`; `?part=system` → the fixture and **no backend request**; "none" → the
  fixture; unreadable with a last-known value → that version; unreadable without → `503`,
  `Retry-After: 120`, `no-store`, and still the capability header; the policy never changes the
  body (FR-015); **channel isolation** — the request's `x-sales-channel` is forwarded and the
  cache is keyed by it — `storefront/test/seo/robots-txt-route.test.ts` (new).
  **Test:** `pnpm --filter storefront exec vitest run test/seo/robots-txt-route.test.ts`
  *The decision is `storefront/lib/seo/robots-txt.ts` (`robotsTxtResponse`), tested with the read injected; the route file is tested through `fetch`. A Next route file may export only its handlers and segment options, so the testable half cannot live in it. Two headers beyond the plan: `Vary: X-Sales-Channel` and `X-Content-Type-Options: nosniff`.*
  *After review: `?part=system` is sent `Cache-Control: no-store`, not the file's `public, max-age=60`; and the handler keeps the composed file per configuration object.*
- [x] T066 [US2] RED — extend `storefront/test/seo/crawler-policy.test.ts` for the
  `crawler-files` read (same classification table as T019).
  *Also closes the gap slice 1's reviewer noted: a read in progress for 5 s or more is taken for dead, and its late answer is ignored.*
- [x] T067 [US2] `storefront/lib/seo/robots-system-rules.ts` (new): the list moved **unchanged**
  out of `storefront/app/robots.ts`, with its comment, plus the renderer. **Test:** T064.
- [x] T068 [US2] Extend `storefront/lib/seo/crawler-policy.ts` with the `crawler-files` read.
  **Test:** T066.
  *Generalised rather than extended: one `createChannelCache(deps, question)` holds every rule, and the policy and the crawler files are two instances of it with separate entries. Slice 1's tests pass unedited.*
  *After review: a completed read refreshes its entry's place in the cache only if the entry still holds it — slice 1's unconditional re-insert let many codes asked for at once grow the cache past its bound and let an evicted read's late answer replace a newer one.*
- [x] T069 [US2] `storefront/app/robots.txt/route.ts` (new, `dynamic = 'force-dynamic'`).
  **Test:** T065.
  *Thin: it calls `robotsTxtResponse` with the process's reader.*
- [x] T070 [US2] **Delete `storefront/app/robots.ts`.** First:
  `grep -rn "app/robots'\|app/robots\"\|robots\.ts" backend/test backend/scripts storefront packages/cli/src --include='*.ts' --include='*.tsx' --include='*.mjs'`
  and repair every importer. Known: `storefront/test/seo/route-declarations.test.ts`
  (`import robots from '../../app/robots'`) — rewrite its `robots` cases against
  `robots-system-rules.ts`; and three comments that name the file
  (`storefront/app/reserved-segments.ts`, `backend/scripts/check-storefront-indexability.ts`,
  `storefront/.env.example` / `deploy/compose.prod.yml`, which say the file is prerendered —
  it no longer is). **Test:** `pnpm --filter storefront exec vitest run test/seo` and
  `pnpm --filter backend exec vitest run test/unit/scripts/check-storefront-indexability.test.ts`
  *Also `storefront/Dockerfile`, which said the same thing as the two files named. `backend/scripts/check-storefront-indexability.ts` and `check-inventory.test.ts` name `robots.ts` only in a sentence about the tree **before** feature 098 and were left alone. `storefront/test/conformance/robots-directive.spec.ts` now reads `?part=system` for its "never closes the whole site" claim, since the whole file may carry an operator's `Disallow: /`.*
- [x] T071 [US2] `storefront/app/reserved-segments.ts`: add `robots.txt` (and correct the
  paragraph that explains why it was absent). **Test:**
  `pnpm --filter backend exec vitest run test/contract/cms/admin-reserved-slug-segments.contract.test.ts`
  and `pnpm --filter backend run check:storefront-indexability`
- [x] T072 [US2] Served proof (`quickstart.md` § *Slice 3*), including a `diff` of the default
  file against the T064 fixture and the `503` case with the backend route blocked and a freshly
  started storefront. Paste into the pull request.
  *Recorded in the slice's report rather than a pull request: this branch was not pushed.*
- [x] T073 [US2] Docs (`packages/modules/seo/docs/seo.md` and both Polish files): what the file
  contains and in what order, reset, the size limit, why a `Disallow: /` defeats `noindex`.
  `composer:generate`. Changeset `minor`, naming for an earlier-scaffolded instance the files to
  copy and the one to **delete**. **Test:** `check:module-docs`, `check:docs-translations`,
  `check:release-intent -- --since origin/master`
  *`@endora-commerce/mod-settings` is in the changeset as well, for `proposedValue` (T056).*
- [x] T074 [US2] Slice verification: the full Slice 1 list, plus
  `pnpm --filter backend run check:entry-presence`, `pnpm --filter backend run check:port-catches`,
  `pnpm --filter backend run check:port-shape`. Because a file was deleted, `test:unit:fast`
  proves nothing here; run the trees that can import or name it:
  `pnpm --filter backend exec vitest run test/contract/cms test/contract/seo test/integration/seo test/integration/blog/url-prefix-validation.test.ts test/unit/scripts`.

---

## Slice 4 — The preview (FR-038 – FR-043, FR-045)

**Goal**: beside *Custom robots.txt instructions* the operator sees the file as it will be
served, with their unsaved text. **Independent test**: `quickstart.md` § *Slice 4*.
**Depends on**: slice 3. **Second-agent review before "ready": yes** — the backend makes an
outbound request to an operator-configured address; the reviewer tests the bounds (timeout, size
cap, no cross-host redirect, fixed paths) and that the endpoint cannot be made to fetch anything
else.

- [x] T075 [US2] RED — `AdminZoneNameSchema` contains `settings.setting.after` and
  `AdminZonePropsMap` types its props per `contracts/admin-surfaces.md` §2.3; the preview query
  and response schemas accept each of the five states and refuse an unknown one — extend
  `packages/contracts/src/seo.test.ts`; add a type-level case where the contracts package keeps
  its zone tests (search `packages/contracts/src` for an existing zone-name test and extend it;
  create `admin-contributions.test.ts` if there is none).
  **Test:** `pnpm --filter @endora-commerce/contracts exec vitest run`
  *Done. The query schema is a strict object, so a member it does not declare — an address, a path — is refused rather than ignored; the response schema also refuses a `base` beside a state that obtained none.*
- [x] T076 [US2] Add the zone member and its props to `packages/contracts/src/admin-contributions.ts`
  (with the doc comment every member carries: where it is mounted, how many times, its props);
  add the preview schemas to `packages/contracts/src/seo.ts`. **Test:** T075, build the package.
  *Done. Also exports `CRAWLER_FILES_CAPABILITY_HEADER`; the storefront keeps its own spelling of the same literal, held by its own test.*
- [x] T077 [US2] RED — the row editor mounts the zone once per row with the documented props,
  passes the **unsaved** text and `dirty`, and does **not** mount it for a `secret` setting —
  `admin/test/modules/settings/setting-row-zone.test.tsx` (new).
  **Test:** `pnpm --filter admin exec vitest run test/modules/settings/setting-row-zone.test.tsx`
  *Done.*
- [x] T078 [US2] Mount `<AdminZone name="settings.setting.after" …>` in
  `packages/modules/settings/src/admin/components/SettingRowEditor.tsx`. **Test:** T077 and
  `pnpm --filter backend run check:admin-zones`. The check's two directions are *declared ⇒
  mounted by a host* and *contributed ⇒ declared* (the enum's own doc comment in
  `admin-contributions.ts`), so T076 alone is red and T076 + T078 is expected green with no
  contributor yet. If it also demands a contributor, do T086 in the same commit.
  *Done; `check:admin-zones` was green with the mount alone. Three existing row tests now render under the session and contribution providers, which a zone mount requires.*
- [x] T079 [P] [US2] RED — the storefront-address resolution, extracted: setting → env →
  fallback, reporting the rung — `packages/modules/seo/src/backend/services/storefront-address.service.test.ts`
  (new). **Test:** `pnpm --filter @endora-commerce/mod-seo exec vitest run src/backend/services/storefront-address.service.test.ts`
  *Done — written together with T083, so it was not seen red on its own.*
- [x] T080 [P] [US2] RED — the preview service with a stubbed `fetch`, one case per row of the
  state table in `contracts/admin-surfaces.md` §3: `ok`; `storefront-outdated` (2xx, no
  capability header); `storefront-unreachable` for a timeout, a refusal, a `500`, a body over
  512 KiB, and a redirect to another host; `address-unknown` makes **no** request; the request
  is a `GET` to exactly `<url>/robots.txt?part=system` with `X-Sales-Channel`; `savedExtra`,
  `savedExtraSource` and `channelsWithOwnValue` are correct for a channel value, an inherited
  value and none — `packages/modules/seo/src/backend/services/crawler-file-preview.service.test.ts`
  (new). **Test:** `pnpm --filter @endora-commerce/mod-seo exec vitest run src/backend/services/crawler-file-preview.service.test.ts`
  *Done. Stricter than listed: **no** redirect is followed, same host included, and an answer that is not `text/plain` is `storefront-unreachable`. Only the origin of the configured address is asked.*
- [x] T081 [US2] RED — contract test for `GET /api/v1/admin/seo/crawler-files/preview`: `401`
  unauthenticated, `403` without `settings:read`, `400` for a bad `file` or a missing channel,
  `200` and the schema; **channel isolation** — previewing channel A returns A's saved text and
  never B's — `backend/test/contract/seo/crawler-file-preview.contract.test.ts` (new).
  **Test:** `pnpm --filter backend exec vitest run test/contract/seo/crawler-file-preview.contract.test.ts`
  *Done — written after T084, so not seen red; held by mutation instead (see the pull request). `file=llms` answers `400` until slice 5, and an unknown channel `404`.*
- [x] T082 [US4] RED — **off state**: extend `backend/test/integration/seo/off-state.test.ts` —
  the preview route answers `503` `MODULE_DISABLED`; and extend
  `backend/test/integration/_admin_surfaces/batch-eight-palette-off-state.test.ts` or the admin
  zone test of T085 so that the zone contribution is absent while `seo` is off and back after.
  **Test:** `pnpm --filter backend exec vitest run test/integration/seo/off-state.test.ts`
  *Done. The route is in `off-state.test.ts`; the zone contributions' absence and return are in `admin/test/modules/seo/crawler-preview-zone.test.tsx`.*
- [x] T083 [US2] `packages/modules/seo/src/backend/services/storefront-address.service.ts` (new);
  make `sitemap-generator.service.ts` use it and delete its private copy. **Test:** T079 and
  `pnpm --filter backend exec vitest run test/contract/seo/sitemap.test.ts test/integration/seo`
  (the sitemap must be unchanged).
  *Done; the sitemap tests are unchanged and green.*
- [x] T084 [US2] `packages/modules/seo/src/backend/services/crawler-file-preview.service.ts`
  (new) and the route in `routes.ts`, gated `requireAdmin('settings:read')` as the route's
  `preHandler`. **Test:** T080, T081, T082, and
  `pnpm --filter backend exec vitest run test/contract/admin_users/permission-inventory.test.ts`
  *Done. `check:channel-resolution` reported the header the request **sends**; the rule (in `packages/cli`) now exempts the key of an object literal under `headers:`, with tests that every read shape is still reported.*
- [x] T085 [US2] RED — the preview's view model as a pure function (state + props → what is
  shown), one case per row of `contracts/admin-surfaces.md` §4, including: unsaved text marked
  not-yet-served; the all-channels case listing unaffected channels; the `NOINDEX` sentence; the
  `Disallow: /` caution; `storefront-outdated`; unreachable and address-unknown still showing the
  operator's part; the shared-address note — `packages/modules/seo/src/admin/zones/preview-model.test.ts`
  (new, `.ts`, no React). Plus one render test that the component is contributed, matched to its
  setting code, and gated — `admin/test/modules/seo/crawler-preview-zone.test.tsx` (new).
  **Test:** `pnpm --filter @endora-commerce/mod-seo exec vitest run src/admin/zones/preview-model.test.ts`
  and `pnpm --filter admin exec vitest run test/modules/seo/crawler-preview-zone.test.tsx`
  *Done.*
- [x] T086 [US2] `packages/modules/seo/src/admin/zones/preview-model.ts` and
  `RobotsTxtPreview.tsx` (new); contribute it in `packages/modules/seo/src/admin/index.ts` with
  `zoneComponent('settings.setting.after', () => import('./zones/RobotsTxtPreview.js'), { match:
  { settingCode: 'seo.robots_txt_custom' }, requiredPermission: 'settings:read' })`; add the
  `crawlerPreview.*` keys to both bundles. Compose with `composeCrawlerFile`. Existing admin-kit
  primitives only. **Test:** T085, `check:admin-zones`, `pnpm --filter backend run i18n:hardcoded`
  *Done. A third file, `preview-client.ts`, holds the one request both contributions share. `mod-seo` gains `lucide-react` as an optional peer (generated manifest, lockfile).*
- [x] T087 [US1] [OD4] The outdated-storefront notice on the *Default robots* row: a second
  contribution matched to `seo.default_robots`, reusing the preview endpoint's `state`, rendering
  only when it is `storefront-outdated`; its case added to T085's model test.
  **Test:** T085's commands.
  *Done as `DefaultRobotsStorefrontNotice.tsx`. Edited for all channels it asks about the first five active channels and names the outdated ones.*
- [x] T088 [US2] `storefront/app/robots.txt/route.ts` already answers `?part=system` (slice 3);
  confirm against the running pair and do the served proof of `quickstart.md` § *Slice 4*,
  including SC-010: the preview's composed text `diff`s empty against `curl /robots.txt` after
  saving. Paste into the pull request.
  *Done against a harness backend, the built storefront and a real admin session; the two blocks on screen `diff` empty against the served file after saving. No storefront file changed.*
- [x] T089 [US2] Docs (the preview, its states, what "outdated" means and how to resolve it);
  `composer:generate`; changeset `minor` naming the new zone member for module authors.
  **Test:** `check:module-docs`, `check:docs-translations`, `check:release-intent -- --since origin/master`
  *Done. `composer:generate` changed nothing; the Polish page and its translation-cache entry are updated.*
- [x] T090 [US2] Slice verification: the full Slice 1 list plus
  `pnpm --filter backend run check:admin-zones`, `pnpm --filter backend run check:admin-surface`,
  `pnpm --filter backend run i18n:hardcoded`, and
  `pnpm --filter backend exec vitest run test/unit/scripts/check-read-size.test.ts test/unit/scripts/read-size-drift.test.ts`.
  **Read sizes**: adding a zone member is a change to `check:admin-zones`' own subject; if its
  recorded read moves outside the band, re-record **that entry only**, measured on a pristine
  clone, with the reason in the commit message.
  *Done; results in the pull request. No recorded read size was touched: `read-size-drift.test.ts` stayed green.*

**After review and the owner's reading of the screenshots (2026-10-12)** — recorded here because
it changes what T080 – T087 delivered:

- *Presentation.* The preview is **one block whose text is the served file**, the operator's lines
  marked inside it, under a heading that says "as served now" or "after saving"
  (`contracts/admin-surfaces.md` §4 is amended to match). It was two blocks.
- *T081 / T084.* `salesChannelCode` is optional and means the system default channel, so an
  administrator who may not list sales channels still gets a preview (FR-045).
- *T086.* What a row watches includes the editing mode, and the row asks again when it stops being
  dirty: a channel's "has its own value" state went stale across All channels → channel → All
  channels.
- *T087.* The notice says the storefront "did not confirm" support and "may" not apply the
  setting, which is what the missing header shows.
- *T084.* The `check:channel-resolution` exemption for a sent header refuses the pattern of a
  destructuring assignment, which has the same shape and is a read.

---

## Slice 5 — `llms.txt` (US3, FR-044)

**Goal**: the storefront serves a per-channel `llms.txt` — generated base plus operator content —
and withdraws it on a non-indexable channel. **Independent test**: `quickstart.md` § *Slice 5*.
**Depends on**: slice 3; T091 – T092 need slice 4. **Second-agent review: no** — it reuses the
reader, the handler shape and the preview already reviewed, and adds no new seam.

> **To decide in this slice, before T093 — the `index`/`follow` coupling in `crawler-files`.**
> The endpoint repeats the channel's robots policy so that `llms.txt` needs one read
> (`contracts/crawler-policy.md` §2). As shipped in slice 3 that makes the whole answer depend on
> `seo.default_robots` being readable: a stored token outside the four choices makes the endpoint
> answer `500`, so a storefront that knows nothing answers that channel's **`robots.txt`** `503`
> — although `robots.txt` reads neither member and FR-015 says the policy has no path to it. It
> takes a row written around the settings API, and it fails closed, so slice 3 kept it. Slice 5 is
> where the two members are first *used*; decide here between (a) keeping them and the coupling,
> (b) answering them as `null`/absent when the token is unreadable, so that only `llms.txt` — which
> needs them — treats the answer as unreadable, or (c) dropping them and having `llms.txt` read
> `robots-policy` as well. (b) and (c) are additive or subtractive changes to a tolerant schema;
> say which in the changeset.
>
> **Decided 2026-10-12 — a variant of (b), and it is additive.** The parts of the answer fail
> apart: the endpoint answers `200` and **names** what it could not read in a new optional member,
> `unreadable` (`'policy'`, `'llmsTxtAdditional'`). `robots.txt` reads neither and is served;
> `llms.txt` needs both and answers `503` while either is named — publishing an invitation on a
> channel that may be non-indexable is the worse error, and a `404` would call an unknown a
> decision. `index` / `follow` stay booleans and read `false, false` when not known.
>
> *Why not (b) as written.* `null` or an absent member retypes two members the contract itself
> calls breaking to retype, and every storefront already carrying the slice 3 reader would read the
> answer as unreadable — so its `robots.txt` would keep answering `503`, which is the defect.
> Naming instead of nulling repairs those storefronts too: a storefront built from `origin/master`
> before this slice, started cold against the new backend, serves the channel's `robots.txt`
> (served proof, step 9c). *Why not (a).* It is the defect. *Why not (c).* Two reads for one file,
> made by a route that cannot share the middleware's copy of the reader, and the texts would still
> be coupled to each other.
>
> *The same rule, applied to the coupling this slice would otherwise have added:* stored `llms.txt`
> content that cannot be served is named as well rather than failing the answer, so a row nobody
> can read under `seo.llms_txt_additional` cannot take `robots.txt` down either. Unreadable
> **`robots.txt` instructions** still fail the whole answer with `500` — every storefront that has
> the endpoint reads that member, and an empty text at `200` would be a file without the
> operator's rules (FR-022); so a corrupt `robots.txt` row does cost the channel its `llms.txt`
> on a cold storefront. That direction is left: it fails closed, on the file nobody depends on.
> `robots-policy` (§1) is unchanged and still answers `500` for the row.

- [x] T091 [US3] [OD5] RED — the `llms` rows of the preview state table (`not-served`; the
  "no llms.txt is served for this channel" view when `!policy.index`) — extend
  `crawler-file-preview.service.test.ts` and `preview-model.test.ts`.
  **Test:** the two commands of T080 and T085.
  *Done, RED first. The model gained a fourth `shows` value, `not-served`, and two notice kinds: `llms-not-served-noindex` (the saved policy forbids indexing — also when the storefront still answers the file inside its own minute) and `llms-not-served` (the storefront says "none" although the saved policy allows indexing: it has not caught up, or sees no `seo`). In both the operator's text is **not** drawn apart: "in place of the blocks". The service also gained a case the table did not have: a `404` **without** the capability header is `storefront-outdated` with no `base` — a storefront that has no such route.*
- [x] T092 [US3] [OD5] `packages/modules/seo/src/admin/zones/LlmsTxtPreview.tsx` (new) and its
  contribution matched to `seo.llms_txt_additional`; the service's `file: 'llms'` branch
  (`/llms.txt?part=base`). **Test:** T091, `check:admin-zones`.
  *Done, as a shared component rather than a second one: `RobotsTxtPreview.tsx` became `CrawlerFilePreview.tsx` with a `file` prop, and `RobotsTxtPreview.tsx` / `LlmsTxtPreview.tsx` are wrappers that name the file — so the two previews cannot come to look or behave differently (an admin test holds their class names equal). `preview-client.ts` keys its answers by file as well, and `reloadRobotsPreviews` became `reloadCrawlerPreviews`: saving the *Default robots* row re-asks about `llms.txt` too, since whether the file exists follows from it. `isPreviewableCrawlerFile` and the route's `400` for `file=llms` are gone. `check:admin-zones` green.*
- [x] T093 [P] [US3] RED — the generated base: the shop name (or the site host when empty), one
  line per `SITEMAP_STATIC_ROUTES` entry with an absolute address, the sitemap; **no** address
  from a family the system rules close (assert against `robots-system-rules.ts`' own list, not a
  copy) — `storefront/test/seo/llms-txt-base.test.ts` (new).
  **Test:** `pnpm --filter storefront exec vitest run test/seo/llms-txt-base.test.ts`
  *Done, RED first. Two deviations. (1) One line per `SITEMAP_STATIC_ROUTES` entry **less a page that would answer "not found" right now** — FR-025 says "where those exist": `/blog` is `404` while the `blog` module is off **or** the channel's `blog.enabled` is `false`, so module presence alone would not do; `lib/seo/llms-txt-pages.ts` asks the question the page itself asks (`getBlogIndex`). `/search` and `/kontakt` are served by the reference storefront unconditionally and are always listed. (2) The shop name is made one line (every run of whitespace, line breaks included, becomes a space), so a name cannot start a list entry of its own; the test holds that against the `robots-system-rules.ts` list too. Titles are English constants keyed by the static routes; a test holds the two sets equal.*
- [x] T094 [P] [US3] RED — the handler: base + additional content; `?part=base`; `404` when
  `!index` whatever the content holds (FR-027) and when the answer is "none" (off state,
  FR-030); `503` when unreadable with nothing known; the capability header on every answer;
  **channel isolation** as T065 — `storefront/test/seo/llms-txt-route.test.ts` (new).
  **Test:** `pnpm --filter storefront exec vitest run test/seo/llms-txt-route.test.ts`
  *Done, RED first; the decision is `lib/seo/llms-txt.ts`. Beyond the list: `503` also when the answer names the policy or the content unreadable (the decision above); `?part=base` is `no-store` and withdrawn under exactly the file's conditions; the `404` is `no-store`; the question about pages is asked once per configuration the reader holds, kept in a `WeakMap` keyed by that object as `robots-txt.ts` keeps its composed file — no second cache; an answer it was not sure of is not kept. One test runs both route files against a backend naming the policy unreadable.*
  *After review: the question about pages is **not** kept in that `WeakMap` any more. As first built it was unbudgeted, unshared and repeated on every request while it failed — reproduced on the served storefront: 2.0 s per request against a hanging blog endpoint with the backend request never aborted, and 10 requests → 10 backend calls against a failing one, each answered `public, max-age=60` without the Blog line. It is now a third instance of the reader's channel cache (`createChannelCache`, exported from `crawler-policy.ts`), so it is shared, aborted at its deadline, refreshed within the 150 ms budget and backed off like the other two reads; and a file built while nothing is known about a listed page is sent `no-store`. The shop name also loses control and bidi-override characters.*
- [x] T095 [US3] RED — backend: `seo.llms_txt_additional` declared (`manifest.test.ts`); the
  `crawler-files` contract and **channel-scope** tests cover `llmsTxtAdditional`; the validator
  covers the code; the **off-state** test covers its `editable: false` — extend the files of
  T056 – T060. **Test:** `pnpm --filter backend exec vitest run test/contract/seo test/integration/seo`
  *Done. The channel-scope integration file now runs every case for both settings (`describe.each`) and holds that writing one text never shows up as the other. The off-state case for the text is an `it.each` over the two codes, and the preview route is probed for `file=llms` as well. The `crawler-files` contract test's "`500` for a robots value outside the four" became "`200`, `unreadable: ['policy']`, and `robots-policy` still `500`". These were written with T096, so only the unit tests (`crawler-files.service.test.ts`, `manifest.test.ts`, the validator's) were seen red.*
- [x] T096 [US3] Declare the setting and its bundle keys — `packages/modules/seo/src/manifest.ts`,
  `i18n/en.json`, `i18n/pl.json`; add the code to the validator's `codes`. **Test:** T095.
  *Done. Also: the module's description and `seo.enabled`'s description now say that the custom `robots.txt` instructions and `llms.txt` go with the module (FR-033).*
- [x] T097 [US3] `storefront/lib/seo/llms-txt-base.ts` (new) and
  `storefront/app/llms.txt/route.ts` (new). **Test:** T093, T094.
  *Done, as four files rather than two: `llms-txt-base.ts` (pure), `llms-txt.ts` (the decision), `llms-txt-pages.ts` (the one I/O the base needs) and `crawler-file-response.ts`, which now holds the headers and the `503` that `robots-txt.ts` and `llms-txt.ts` share — `robots-txt.ts` re-exports the names its tests import, and what it serves is unchanged (served proof, step 8: byte-identical bodies and headers against a storefront built from `origin/master`). **And one file the plan did not list: `lib/seo/robots-directive.ts`.** `/llms.txt` was a *document* to the middleware — `.txt` is not among the extensions the old matcher excluded — so with the backend down a process holding the last-known file would have answered the outage page instead (FR-029). `isDocumentPath` now answers `false` for that exact address; `middleware-robots.test.ts` records it as the one deliberate departure from the matcher before.*
- [x] T098 [US3] `storefront/app/reserved-segments.ts`: add `llms.txt` (FR-028). **Test:**
  `pnpm --filter backend exec vitest run test/contract/cms/admin-reserved-slug-segments.contract.test.ts`
  and `pnpm --filter backend run check:storefront-indexability`
  *Done; both checks green. `BLOG_RESERVED_URL_PREFIXES` was left alone: a blog prefix cannot contain a dot.*
- [x] T099 [US3] Served proof (`quickstart.md` § *Slice 5*) and the off-state paragraph. Docs,
  both languages; `composer:generate`; changeset `minor` naming the two new storefront files for
  earlier-scaffolded instances. **Test:** `check:module-docs`, `check:docs-translations`,
  `check:release-intent -- --since origin/master`
  *Done; the served proof is `slice5-proof-transcript.txt` in the session scratchpad and is summarised in the report, since this branch was not pushed. `composer:generate` changed `docs/docs/module-reference/seo.md` (the new setting's row); its Polish page and both translation-cache entries are updated. The changeset names nine storefront changes, not two — see T097 — and `@endora-commerce/mod-settings` is not in it: nothing it publishes changed.*
- [x] T100 [US3] Slice verification: the full Slice 1 list plus `check:admin-zones` (if T092 is
  in) and `pnpm --filter backend run i18n:hardcoded`.
  *Done; results in the report.*

---

## After the last slice

- [x] T101 Re-read `spec.md` FR-001 – FR-045 against the merged code and tick each against the
  test named in `plan.md` § *Requirement → test*; report any FR with no green test.
  *Done 2026-10-12, against `origin/master` (`ae9f50220`) plus the slice 5 branch. The table below
  is the result. `plan.md` named some test files that were never written under that name; the
  table names the file that holds the requirement today.*
- [x] T102 Hand `research.md` R11's file list to whoever maintains the paid repository's demo
  storefront copy (the commercial modules' checkout); this task does not touch that
  repository. Configuring the demos is the operational follow-up the spec places out of scope.
  *The list is in the slice 5 report, taken from `git diff --name-status v0.105.0..HEAD -- storefront/`
  rather than from R11, which is short of it by six files. Not handed to anyone by this task: the
  report goes to the orchestrator.*

### T101 — requirement → the test that holds it

**met** — a green test holds the requirement. **partly** — the gap is stated.

| FR | | Held by |
| --- | --- | --- |
| FR-001 – FR-003 | met | `packages/modules/seo/src/backend/manifest.test.ts` (the three settings, the closed list, the defaults); `backend/test/integration/seo/robots-policy-channel-scope.test.ts`, `crawler-files-channel-scope.test.ts` (channel → all-channels → default, for each setting) |
| FR-004 | met | `packages/contracts` `multiline` refinement tests; `admin/test/modules/settings/` row-editor tests; `backend/test/contract/seo/crawler-files.contract.test.ts` ("returns the text exactly as stored") |
| FR-005 | met | `crawler-files-channel-scope.test.ts` (reset per channel and for all, for both texts); `storefront/test/seo/robots-system-rules.test.ts` (the generated rules are not configuration) |
| FR-006 | met | `crawler-text-validator.test.ts`; `crawler-files-channel-scope.test.ts` § *the size limit* (both settings, bytes, en + pl) |
| FR-007 | **partly** | `backend/test/integration/seo/default-robots-write.test.ts` holds refusal without `settings:write` and the audit entry with before/after **for `seo.default_robots`**. For the two texts the refusal is held (`crawler-file-preview.contract.test.ts`, the FR-045 cases) and the audit entry is the settings module's own, generic test — no `seo` test names either text in an audit assertion |
| FR-008 | met | `manifest.test.ts` § *seo bundles* (en + pl, each description's required statements); `check:bundle-pairing` |
| FR-009 | met | `backend/test/integration/_admin_surfaces/batch-eight-palette-off-state.test.ts`; `check:action-route-permissions` |
| FR-010, FR-021 | met | `storefront/test/seo/crawler-policy.test.ts` (fresh, stale-refresh, bounds); served proof: a saved change visible after 60 s |
| FR-011, FR-019 | met | `robots-system-rules.test.ts` against the pre-feature capture; served proof step 8 (byte-identical to a storefront built from `origin/master`) |
| FR-012 – FR-013 | met | `storefront/test/seo/robots-directive.test.ts`, `layout-robots.test.ts`, `middleware-effect.test.ts` |
| FR-014 | **partly** | `middleware-effect.test.ts`, `middleware-robots.test.ts` (documents and files, the matcher). Not re-verified in slice 5 beyond what those hold: the header on not-found and outage documents was read off the served proof only where it happened to appear (`/llms.txt` `404` on a `NOINDEX` channel carries it) |
| FR-015, FR-016 | met | `robots-txt-route.test.ts` ("never changed by the default robots policy", and since slice 5 "served when the policy could not be read"); `sitemap-*.test.ts` unchanged |
| FR-017 | met | `crawler-policy.test.ts`; `middleware-effect.test.ts` |
| FR-018, FR-020, FR-023 | met | `packages/contracts/src/seo.test.ts` (`composeCrawlerFile`); `robots-txt-route.test.ts`; `crawler-files-channel-scope.test.ts` |
| FR-022 | met | `robots-txt-route.test.ts` § *when the instructions cannot be read*; served proof steps 1 and 11 |
| FR-024 | met | `storefront/test/seo/llms-txt-route.test.ts` § *what is served* |
| FR-025 | **partly** | `llms-txt-base.test.ts` (the name, the list, no address under a `robots-system-rules.ts` prefix), `llms-txt-route.test.ts` § *pages this storefront does not serve right now*. Gaps: only `/blog` is conditional — `/search` and `/kontakt` are listed whatever the `search` module or a contact form's backend is doing, because the reference storefront serves both pages unconditionally; the titles are English in every language; and a shop that sets `blog.url_prefix` to something other than `blog` is still pointed at `/blog`, which is where this storefront serves it |
| FR-026 | met | `llms-txt-route.test.ts`; served proof step 3 (CRLF, a byte order mark, non-ASCII) |
| FR-027 | met | `llms-txt-route.test.ts` § *when it is not served*; served proof step 4 |
| FR-028 | met | `storefront/test/seo/llms-txt-route.test.ts` ("reserves its address": `RESERVED_TOP_LEVEL_SEGMENTS` names `llms.txt` and `robots.txt`); `check:storefront-indexability`, which reconciles that array against the route tree in both directions, so the entry cannot be dropped while the route exists; and independently of both, `cmsSlugRe` (`packages/contracts/src/cms.ts`) admits no dot, so no page slug can be `llms.txt`. *(This row first cited `admin-reserved-slug-segments.contract.test.ts`, which holds the refusal mechanism and names neither file.)* |
| FR-029 | met | `llms-txt-route.test.ts` (isolation, last-known, `503`, and § *the question about the blog is the reader's to remember*); `spec.md` FR-029 was amended with slice 5 — an answer naming a member unreadable is `503` even when a version is known; `middleware-robots.test.ts` (`/llms.txt` is a file, so the last-known file is served while the backend is down); served proof step 11 |
| FR-030, FR-031 | met | `llms-txt-route.test.ts`, `robots-txt-route.test.ts` (`MODULE_DISABLED`, `404`); `backend/test/integration/seo/off-state.test.ts`; served proof step 6 |
| FR-032 | met | `off-state.test.ts` (read-only, values kept, restored, for all three settings; the preview route refuses for both files); `admin/test/modules/seo/crawler-preview-zone.test.tsx` ("vanishes with the module", three contributions); `batch-eight-palette-off-state.test.ts` |
| FR-033 | **partly** | `manifest.test.ts` § *what switching the module off withdraws* holds the English sentence in the module's description (shown on the platform modules screen) and in `seo.enabled`'s description; § *seo bundles* holds the Polish one (`settingLabels.seo.enabled.description`, added in slice 5). **The second half is still not met as written:** the Settings screen does not show that description in either language — an activation setting's row is `ActivationPointerRow`, one fixed sentence pointing at the Modules screen. Seen in the real admin session of slice 5 |
| FR-034 | **partly** | `off-state.test.ts` covers the backend half in the deactivated-while-available case; the storefront half (pages, `robots.txt`, `/llms.txt`, the header) is held by the storefront's classification tests and the served proof, not by one test that drives a storefront against a switched-off module |
| FR-035, FR-036 | met | `check:storefront-indexability` unchanged and green; `layout-robots.test.ts`; `route-declarations.test.ts` |
| FR-037 | met | `check:module-docs`, `check:docs-translations` (en + pl, `packages/modules/seo/docs/seo.md`) — which hold that the page exists and is translated, not what it says |
| FR-038 – FR-043 | met | `preview-model.test.ts`; `crawler-file-preview.service.test.ts`; `crawler-file-preview.contract.test.ts`; `crawler-preview-zone.test.tsx`; `check:admin-zones` |
| FR-044 | met | the `llms` cases of the four files above; real admin session, slice 5 (served, unsaved, not served, storefront stopped; block equal to the served file byte for byte) |
| FR-045 | met | `crawler-file-preview.contract.test.ts` (a `settings:read`-only administrator, both files; one who may not list channels); `crawler-preview-zone.test.tsx` (en + pl) |

## Follow-ups recorded with slice 5 — not done on its branch

- **The preview endpoint answers `500` for a corrupt *Default robots* row**, for both files
  (`crawler-file-preview.service.ts`: the preview's `policy` has no "not known"), so the row shows
  "the preview could not be loaded". Since slice 5 that is inconsistent with the storefront,
  which serves the channel's `robots.txt` regardless (`contracts/crawler-policy.md` §2.2). The
  preview should show the `robots.txt` block and say that the policy cannot be read; it needs an
  additive member on `adminCrawlerFilePreviewSchema`.
- **Translated link titles in the generated `llms.txt` base.** They are English constants
  (`LLMS_TXT_PAGE_TITLES`). Whether they should follow the sales channel's language is with the
  owner; nothing is changed until that is answered.
- **FR-033 on the Settings screen** — the activation row does not show the setting's description
  (T101 table). Showing it is a change to `mod-settings`' `ActivationPointerRow`, for every
  module.
- Two defects found in passing and filed as issues by the coordinator, outside this feature: the
  Settings page re-baselines its rows for the previous channel when a list request lands after a
  channel switch; and `DELETE /api/v1/admin/settings/<code>/values` with a JSON content type and
  an empty body answers `500`.

## Review summary

| Slice | Second-agent review before "ready" | Why |
| --- | --- | --- |
| 1 | **yes** | middleware on every request; widened matcher; the `noindex` promise itself |
| 2a | no | presentation with a fallback to today's behaviour |
| 2b | **yes** | migration on a platform table |
| 3 | **yes** | deletes an imported file; public file gains a `503` path; lifecycle edge |
| 4 | **yes** | backend-initiated outbound request to an operator-configured address |
| 5 | no | reuses reviewed seams |
