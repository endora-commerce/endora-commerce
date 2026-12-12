---
description: "Task list for spec 206 — operator-editable module translations"
---

# Tasks: Operator-editable module translations

**Input**: `specs/206-module-translation-overrides/` — `spec.md`, `plan.md`, `research.md`,
`data-model.md`, `contracts/`.
**Tests**: required (Principle III). In every WP the test tasks come first and must fail before the
implementation tasks start.
**Organization**: by work package (WP-1 … WP-9), each one mergeable PR from its own branch off
`origin/master`, opened after its dependencies merged (`plan.md` § *Work packages*). Each WP's issue
links back here.

## Format: `[ID] [P?] [WP] [FR/US] Description`

- **[P]**: can run in parallel with the other [P] tasks of the same WP (different files).
- Paths are repository-relative. `_i18n` = `packages/modules/_i18n`.

## Rules for every WP

- Read `AGENTS.md` and the routed documents for what the WP touches before writing anything.
- `pnpm run build:packages` before running anything; rebuild a package after editing it.
- A PR touching `packages/` carries a changeset; a breaking change carries its upgrade-note section
  (EN and PL, text in `plan.md` § *Breaking changes*).
- After adding a migration, entity, admin subpath or package export: `composer:generate`,
  `manifests:generate`, `pnpm install --lockfile-only`, commit the results.
- Do not use `git stash`; no interactive commands.
- **Verify** (every WP, plus the WP's own targeted commands): `pnpm -r run typecheck`,
  `pnpm -r run lint`, `pnpm run check:naming && pnpm run check:language`.

---

## WP-1 (#2417) — Contracts and the message-format toolkit (phase 1)

**Depends on**: — · **Touches**: `packages/contracts`, `packages/modules/carts/i18n`,
`packages/modules/carts/src/admin` (one key), `backend/test/unit/_i18n/` · **FRs**: FR-007, FR-014
(type), FR-015, FR-020–FR-025 (shapes), FR-030–FR-039, contracts for all later WPs.

- [x] T001 [P] [WP-1] [FR-030, FR-031, FR-036, FR-037] Failing tests `packages/contracts/src/translation-messages.test.ts`: `parseMessage` (placeholders, every tag form, balanced/nested, link-in-link refused, literal `<` in a default), `validateOverride` every code in `contracts/message-format.md` § 4 incl. `pl`, `en`, `ja`, `ar` category sets and an unknown language (`other` only), tag multiset equal in any order.
- [x] T002 [P] [WP-1] [FR-015] Failing tests: `selectForm` and the group-fallback helper (`resolvePluralGroup(chain, …)`) never mix languages; English rules used for an English fallback.
- [x] T003 [P] [WP-1] [FR-034, FR-039] Failing tests: `renderPlain` (tags dropped, links `text (url)` in mail mode), `renderHtml` (escaped text, values and href; `<strong>`, `<em>`, `<a>`; missing link → text only); no output path emits a tag from message text.
- [x] T004 [P] [WP-1] [FR-007, FR-014] Failing tests: `TranslationLanguageSchema`, `translationLanguageOf('de-AT') === 'de'`.
- [x] T005 [P] [WP-1] Failing schema tests `packages/contracts/src/translation-overrides.test.ts` for every request/response in `contracts/http-api.md` and the `i18n.overridesDir` manifest field (`modules.ts`).
- [x] T006 [WP-1] Implement `packages/contracts/src/translation-messages.ts` (pure, no dependency) and export it.
- [x] T007 [WP-1] Implement `packages/contracts/src/translation-overrides.ts`, `TranslationLanguageSchema` in `platform-language.ts` (keep `SupportedLanguageSchema` unchanged), `i18n.overridesDir` in `modules.ts`, the event payload type for `i18n.translations.changed`.
- [x] T008 [WP-1] Failing test `backend/test/unit/_i18n/bundle-message-format.test.ts` over every registered bundle: no key is both message and group base (a group = English `.other` plus another category; a lone `.other` is a message); no `K_one`/`K_other` underscore spelling; tag multisets agree across languages; no invalid tag token. Then rename `carts` `minicart.item_count_one/_other` → `minicart.item_count.one/.other` in both bundles (no call site exists), `product_feeds` `builder.needsAttention` → `.other`, and drop the unused `pwa` `push.queued`.
- [x] T009 [WP-1] Changeset (contracts, carts: minor/patch); upgrade note "module and overlay authors": the format contract (tags, plural groups) and the `carts` key rename, EN + PL.

**Verify**: `pnpm --filter @endora-commerce/contracts run test`;
`pnpm --filter backend exec vitest run test/unit/_i18n/`.

---

## WP-2 (#2418) — Backend core: store, resolver layers, caches, languages, overlay files (phase 1)

**Depends on**: WP-1 · **Touches**: `_i18n` (`src/backend/services/*`, `entities/`, `migrations/`,
`routes.admin.ts`, `index.ts`, `manifest.ts` error codes, `i18n/`, `docs/`),
`packages/platform/src/kernel/i18n/request-language.ts`, `packages/platform/src/lifecycle/` (overridesDir
refusal at composition), `deploy/nginx.example.conf`, `.warden/nginx/api/default.conf`,
`backend/test/integration/_i18n/`, upgrade notes · **FRs**: FR-001, FR-002, FR-004–FR-008,
FR-010, FR-013, FR-014, FR-015 (backend), FR-040–FR-042, FR-050–FR-053, FR-062 · **Breaking**: B-1, B-2.

- [x] T010 [P] [WP-2] [FR-004, FR-008] Failing resolver tests (`_i18n/src/backend/services/translation-resolver.test.ts`): five layers in order; English chain; channel step skipped with no channel; a null channel never reads another channel's delta; `incompatible`/`orphaned` overrides not applied; plural group resolved as a unit.
- [x] T011 [P] [WP-2] [FR-008] Failing tests for the ambient channel rule (`research.md` § R16): admin path → instance; admin actor → instance; customer/anonymous/API-key on a storefront path → resolved channel; explicit `options.channel` wins; `null` forces instance.
- [x] T012 [P] [WP-2] [FR-050, FR-051] Failing integration test `backend/test/integration/_i18n/override-cross-process.integration.test.ts`: two compositions, one Redis — a row written through one is answered by the other's `translate()` without restart; no SQL per `translate()` (query counter); TTL path with the subscriber stopped.
- [x] T013 [P] [WP-2] [FR-007, FR-010, FR-013, FR-014] Failing tests: enabled set = `{en,pl}` ∪ active languages' primary subtags, refreshed on `languages.changed`; `normalise('de-AT')` → `de` only when `de` is enabled; bundle route and preferred-language accept an enabled code, refuse a disabled one; `GET /api/v1/admin/i18n/languages`.
- [x] T014 [P] [WP-2] [FR-005] Failing tests: overlay `overridesDir` files loaded and layered; a core or package manifest declaring it is refused at composition (`I18N_OVERRIDES_NOT_OFFERED`); overlay switched off → layer gone; two overlays on one key → boot report, dependency-then-id order; deployment-scoped test that every overlay override passes `validateOverride`.
- [x] T015 [P] [WP-2] [FR-040, FR-041, FR-042] Failing tests for status derivation (`research.md` § R6) after reconcile, install, reload and an instance write beneath channel rows; deleted channel → `orphaned`.
- [x] T016 [P] [WP-2] [FR-053] Failing route test: `ETag` and 304 on the bundle route; response not re-parsed per request.
- [x] T017 [P] [WP-2] [FR-062] Failing off-state test: an off module's overrides kept and not served for its keys; back on → applied.
- [x] T018 [WP-2] Migration (`migration:new` in `_i18n`) and `TranslationOverride` entity per `data-model.md` (check the PostgreSQL floor for `nulls not distinct`); `composer:generate`.
- [x] T019 [WP-2] `services/translation-snapshot.ts` (instance snapshot + derived catalogue, generation counter), `services/channel-delta.ts`, `services/translation-languages.ts` (via `LanguageReadPort`); Redis channel `b2b:_i18n:translations-changed` through `subscribeWhenReady`; `InProcessCacheRegistry` registration; emit `i18n.translations.changed`.
- [x] T020 [WP-2] Rework `I18nService.translate` onto the snapshot/delta (drop the `max(version)` probe; keep `reconcile-timing.test.ts` green); add `translatePlural`, `translateRich` and `options.channel` to `AdminI18nTranslatePort` (additive).
- [x] T021 [WP-2] Overlay override loader beside `bundle-loader.ts`; composition refusal in the platform lifecycle.
- [x] T022 [WP-2] Status derivation service run from the reconciler and after writes (`command-coverage-ignore` with the reconciler's reason).
- [x] T023 [WP-2] Widen `request-language.ts` `normalise` to the enabled set (provider registered by `_i18n`); widen the bundle route and preferred-language schemas; add `GET /api/v1/admin/i18n/languages`; ETag.
- [x] T024 [WP-2] Error codes in `_i18n` manifest with EN/PL sentences (`check:error-translations`).
- [x] T025 [WP-2] gzip lines in `deploy/nginx.example.conf` and `.warden/nginx/api/default.conf` (`plan.md` § *Compression*).
- [x] T026 [WP-2] Developer docs (`_i18n/docs/`, EN + PL mirror): layers, overlay `overridesDir`, channel rule, port options. Upgrade notes B-1, B-2, operator gzip note, module-author `overridesDir` note (EN + PL). Changeset.

**Verify**: `pnpm --filter @endora-commerce/mod-i18n run test`;
`pnpm --filter backend exec vitest run test/unit/_i18n test/integration/_i18n` (needs
`pnpm run dev:infra:test`); `pnpm --filter backend run check:error-translations`;
`DEPLOYMENT=example pnpm --filter backend exec vitest run <overlay override test>`.

---

## WP-3 (#2419) — Editor API: queries, Commands, permissions (phase 1)

**Depends on**: WP-2 · **Touches**: `_i18n` (`routes.translations.ts`, `services/translation-catalogue-query.ts`,
`services/translation-override-commands.ts`, `manifest.ts` permissions, `i18n/`),
`backend/test/integration/_i18n/`, `backend/test/contract/` · **FRs**: FR-001, FR-003 (platform
part), FR-006, FR-010–FR-012, FR-020–FR-023, FR-030–FR-035, FR-037, FR-043, FR-044, FR-060, FR-061,
FR-062.

- [x] T030 [P] [WP-3] [FR-020, FR-021] Failing contract tests for `GET …/translations`, `…/entry`, `…/summary` (`contracts/http-api.md`): filters, search in any shown language, paging, inheritance badges, inactive modules absent.
- [x] T031 [P] [WP-3] [FR-022, FR-023, US2] Failing tests: set/revert at instance; set/reset at channel; channel inherits instance; reset leaves instance untouched; inactive channel refused.
- [x] T032 [P] [WP-3] [FR-030–FR-035, FR-037] Failing tests: every validation code mapped to 422 `TRANSLATION_OVERRIDE_INVALID` with findings; warnings on 200; `VERSION_CONFLICT`; disabled language 422.
- [x] T033 [P] [WP-3] [FR-061] Failing tests: one audit entry per write with scope and before/after texts; Commands named per `plan.md` § *Commands*.
- [x] T034 [P] [WP-3] [FR-060] Failing tests: `translations:read` / `translations:write` gates (403 before validation); permission inventory and labels in both bundles.
- [x] T035 [P] [WP-3] [FR-012, FR-043] Failing tests: completeness per language/surface/module (groups complete only with every category; channel rows not counted); status counts.
- [x] T036 [P] [WP-3] [FR-044] Failing tests: review → `current` with new base hash; delete orphan only when `orphaned`.
- [x] T037 [WP-3] Implement queries over the WP-2 catalogue (in memory), Commands through `CommandBus.run`, routes as `preHandler` gates, Redis publish after commit.
- [x] T038 [WP-3] Manifest permissions `translations:read`, `translations:write` with EN/PL labels; extend coverage to translation languages. Upgrade note (operators): the two new codes and that no role holds them. Changeset.

**Verify**: `pnpm --filter @endora-commerce/mod-i18n run test`;
`pnpm --filter backend exec vitest run test/integration/_i18n test/contract/_i18n`;
`pnpm --filter backend exec vitest run test/unit/admin_roles` (permission labels and inventory).

**After WP-4 (FR-022)**: the Scope picker read `GET /api/v1/admin/sales-channels`, which a role
holding only `translations:read` / `translations:write` is refused. `_i18n` now serves
`GET /api/v1/admin/i18n/translations/channels` under `translations:read` (`contracts/http-api.md`),
read through the kernel's `salesChannelResolutionPort`, and the picker takes it through
`SalesChannelPicker`'s `loadChannels` prop.

---

## WP-4 (#2420) — Admin screen: Settings → Translations (phase 1)

**Depends on**: WP-1 (build with a mocked API), merge after WP-3 · **Touches**: `_i18n/src/admin/` (new
subpath), `_i18n/package.json` exports, `_i18n/src/manifest.ts` (palette action, admin entry),
`_i18n/i18n/`, `_i18n/docs/` + PL mirror, `admin/test/modules/_i18n/` · **FRs**: FR-010–FR-012,
FR-020–FR-026, FR-033, FR-043, FR-044, FR-063 · US1–US6, US9.

- [ ] T040 [WP-4] Designer pass (`endora-commerce-designer`, `.claude/skills/ux-laws/SKILL.md`) on the list, scope and language pickers, side panel, inheritance badges, plural fields, tag/placeholder chips; record decisions in the PR. *(Open: the screen was built against `ux-laws` by the implementing session and its decisions are in the PR; the `endora-commerce-designer` pass itself has not run.)*
- [x] T041 [P] [WP-4] [FR-021, FR-022] Failing tests: list renders, filters and search drive the query; scope picker shows active channels; language picker shows native label and completeness.
- [x] T042 [P] [WP-4] [FR-024, FR-025, US3, US5] Failing tests: plural fields per target-language category (`pl` 4, `en` 2, `ja` 1); previews; placeholder and tag chips insert tokens; client-side `validateOverride` shows findings before save.
- [x] T043 [P] [WP-4] [FR-023, FR-044] Failing tests: revert/reset/review/delete-orphan flows; version-conflict state shows current text.
- [x] T044 [P] [WP-4] [FR-026] Failing tests: palette action present for `translations:read`, absent without it; `check:action-route-permissions`.
- [x] T045 [P] [WP-4] Accessibility test (axe) of the page and side panel.
- [x] T046 [WP-4] Implement the screen from admin-kit primitives; English source shown for a language with no shipped text; channel note on every key.
- [x] T047 [WP-4] Package `./admin` export, admin registration, `composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`.
- [x] T048 [WP-4] Operator docs page (EN + PL), upgrade note (operators): the screen. Changeset.

**Verify**: `pnpm --filter admin exec vitest run test/modules/_i18n`; `pnpm --filter backend run i18n:hardcoded`;
`pnpm --filter backend run check:text-budget`; `pnpm --filter backend run check:action-route-permissions`.

---

## WP-5 (#2421) — Admin kit: plurals, formatting, wider languages (phase 1)

**Depends on**: WP-1; the language picker merges after WP-2 · **Touches**:
`packages/admin-kit/src/i18n/*`, `packages/admin-shell/src/` (profile language picker),
`packages/modules/*/src/admin/**` (≈16 files with `Intl.PluralRules`, `quote_requests/src/admin/plural.ts`),
`eslint.config.js`, `admin/test/kit/`, `admin/test/i18n/` · **FRs**: FR-013, FR-015, FR-034, FR-039 (admin) · **Breaking**: B-3.

- [x] T050 [P] [WP-5] [FR-015] Failing tests `tPlural`: form chosen with the rules of the answering language; group fallback to English as a unit.
- [x] T051 [P] [WP-5] [FR-039] Failing tests `tRich`: `<strong>`/`<em>`, caller link render function, values; plain `t()` on a tagged key returns text and warns once in development.
- [x] T052 [P] [WP-5] [FR-013] Failing tests: the language picker lists `GET /api/v1/admin/i18n/languages`; choosing `de` loads `de` + English fallback.
- [x] T053 [WP-5] Implement `tPlural`, `tRich`, widen language types to `string`; replace the three `interpolate` copies with the contracts toolkit. *(WP-5 replaced the admin kit's copy; the `_i18n` backend copy is WP-2's resolver and the storefront's `lib/i18n/format.ts` is WP-8's.)*
- [x] T054 [WP-5] Migrate every admin `Intl.PluralRules` call site and `translatePlural` to `tPlural`; add an ESLint rule refusing `Intl.PluralRules` in admin sources outside `packages/admin-kit/src/i18n/`.
- [x] T055 [WP-5] Grep `../paid-modules` (read-only) for `SupportedAdminLanguage` / `language ===` uses and list them in the PR. Upgrade note B-3 (EN + PL). Changeset.

**Verify**: `pnpm --filter admin exec vitest run test/admin-kit test/kit test/i18n` (the kit's tests live in `admin/test/`);
`pnpm --filter admin run test`; `pnpm --filter '!backend' run test`.

---

## WP-6 (#2422) — Backend consumers: channel, palette cache, plural and rich (phase 1)

**Depends on**: WP-2 · **Touches**: `packages/modules/admin_actions/src/backend/`,
`packages/modules/customer_notifications/src/backend/`, `packages/modules/cms/src/backend/services/contact-form/`,
any other out-of-request `translate()` caller found by T060 · **FRs**: FR-002, FR-008(c), FR-039 (mail),
FR-055 · US2-5.

- [x] T060 [WP-6] Inventory: every `adminI18nService` / `AdminI18nTranslatePort` caller; classify in-request (nothing to do) vs out-of-request with a record channel (pass it) vs admin-addressed (instance); record the table in the PR.
- [x] T061 [P] [WP-6] [FR-008] Failing tests per out-of-request sender: a channel override is used for a record on that channel, the instance text for another.
- [x] T062 [P] [WP-6] [FR-055] Failing test: palette labels change after an instance override event; a channel-scope event does not drop the cache.
- [x] T063 [P] [WP-6] [FR-039] Failing test: the contact-form mail renders a tagged fixture key as escaped HTML and plain text.
- [x] T064 [WP-6] Implement: pass `options.channel`; `admin_actions` subscribes to `i18n.translations.changed`; mail paths use `translateRich` + `renderHtml`/`renderPlain`. Changesets.

**Verify**: targeted module tests for each touched module;
`pnpm --filter backend exec vitest run test/integration/customer_notifications test/integration/admin_actions`.

**As built (WP-6)**: the T060 inventory is in the PR. FR-008's last sentence decides three senders the
task list did not name: the contact-form e-mail, the forms shop notification and the
organization-registration e-mail go to the shop's recipients and are asked for instance wording
explicitly (the contact form and the registration e-mail are sent inside a buyer's request, whose
ambient scope would be its channel). The ruling on the palette widened
`GET /api/v1/admin/admin-actions` and global search to every enabled language, through
`isEnabledTranslationLanguage` on the kernel barrel. Documents (order, invoice and quote PDFs) and
rich rendering of the forms e-mails are left for a follow-up, #2444. After review: the in-code order confirmation
passes the order's channel; an invitation's role label passes the channel its accept link is built
on; `_i18n` announces a full drop as `scope: 'all'`, and the palette keeps no result a change
overtook and expires its snapshots after five minutes.

---

## WP-7 (#2423) — Storefront surface on the backend (phase 2, stretch for 0.115.0)

**Depends on**: WP-3 · **Touches**: `_i18n` (migration, `TranslationCatalogueSnapshot` entity,
`services/storefront-catalogue.ts`, `routes.storefront.ts`, editor queries for `surface=storefront`,
`i18n/`) · **FRs**: FR-003, FR-008(a), FR-052, FR-054 (backend), FR-041 (storefront refresh) · US7.

- [x] T070 [P] [WP-7] [FR-003] Failing tests: catalogue pull with `If-None-Match`, timeout, snapshot kept on failure, `STOREFRONT_CATALOGUE_UNAVAILABLE`; locale tags mapped to translation languages; refresh route.
- [x] T071 [P] [WP-7] [FR-008, FR-054] Failing contract tests `GET /api/v1/i18n/storefront-overrides`: entries only, layers 3–5, channel from the middleware (header or `salesChannel` query), cross-channel isolation, null/unknown channel behaviour; ~~feature-154 access refusal~~ — replaced by the ruling on #2449: the route is `salesChannelAccess: 'open'`, a sign-in-only channel answers anonymously with its own wording.
- [x] T072 [P] [WP-7] [FR-052] Failing test: an instance write posts `i18n:storefront:<lang>`, a channel write `i18n:storefront:<lang>:<code>` through `StorefrontRevalidator`.
- [x] T073 [P] [WP-7] Failing tests: editor list/entry/commands/status with `surface=storefront`.
- [x] T074 [WP-7] Migration + entity + `composer:generate`; implement pull service, delivery route, revalidation, storefront rows in the WP-3 queries and status derivation. Changeset.

**Verify**: `pnpm --filter @endora-commerce/mod-i18n run test`;
`pnpm --filter backend exec vitest run test/integration/_i18n test/contract/_i18n`.

---

## WP-8 (#2424) — Storefront app (phase 2, stretch for 0.115.0)

**Depends on**: WP-1 (build against a mocked endpoint), merge after WP-7 · **Touches**:
`storefront/lib/i18n/{messages.ts,format.ts,plural.ts}`, new `storefront/lib/i18n/overrides.ts` +
`TranslationOverridesProvider`, `storefront/app/layout.tsx`, `storefront/app/api/i18n/catalogue/route.ts`,
`storefront/lib/account/labels.tsx` (`richText`), `storefront/test/i18n/` · **FRs**: FR-003, FR-015,
FR-039, FR-054 · **Breaking**: B-4.

- [x] T080 [P] [WP-8] [FR-054] Failing tests: a server component and a client component both render an override; a page that was static stays static (`route-coverage` style check); the delta is the only extra payload.
- [x] T081 [P] [WP-8] Failing tests: `GET /api/i18n/catalogue` shape, hash, 304.
- [x] T082 [P] [WP-8] [FR-015, FR-039] Failing tests: storefront `tPlural` group fallback; `tRich` with `LocalizedLink`; `richText` call sites unchanged in output.
- [x] T083 [WP-8] Implement `loadTranslationOverrides()` (fetch with `revalidate: 300`, both tags, `salesChannel` in the URL), merge in `tForLocale`'s server path, provider in `app/layout.tsx`, catalogue route, `tPlural`/`tRich`.
- [x] T084 [WP-8] Upgrade note B-4 (EN + PL). No changeset (application).

**Verify**: `pnpm --filter storefront run test`; `pnpm --filter storefront run typecheck`;
`pnpm --filter storefront run build`; `pnpm --filter backend run i18n:hardcoded`.

---

## WP-9 (#2425) — CSV export/import and key renames (phase 3, stretch for 0.115.0)

**Depends on**: WP-3 (storefront rows once WP-7 merged) · **Touches**: `_i18n`
(`routes.translations-csv.ts`, `services/translation-csv.ts`, `services/key-renames.ts`, reconciler hook,
`i18n/`), `_i18n/src/admin/` (export/import buttons, after WP-4), the CSV codec (`import_export`'s
`csv-codec.ts` — publish it through a port or move it to a shared place; decide in the PR, do not
copy) · **FRs**: FR-070, FR-071 · US10.

- [x] T090 [P] [WP-9] [FR-070] Failing tests: export columns and filters; import dry run reports every finding per row and writes nothing; a real import with any error writes nothing; one Command per changed row; 5 MB cap.
- [x] T091 [P] [WP-9] [FR-071] Failing tests: `renames.json` moves overrides on reconcile, audited `.renamed`, target missing → left and listed `orphaned`.
- [x] T092 [WP-9] Implement routes, codec reuse, rename handling; admin buttons; EN/PL strings; operator docs section; changeset.
  - As built: the codec moved to `@endora-commerce/contracts` (`csv-codec.ts`), shared by
    `import_export` and `_i18n`; the columns, concurrency and batch Command are in
    `contracts/http-api.md` § CSV *As built*; renames in `contracts/ports-and-manifest.md`. Storefront
    rows were refused (`SURFACE_UNSUPPORTED`) until WP-7 (#2449) served that surface; since it is on
    `master` they export and import like platform rows, and `SURFACE_UNSUPPORTED` is left for a
    `surface` cell that names neither.

**Verify**: `pnpm --filter @endora-commerce/mod-i18n run test`;
`pnpm --filter backend exec vitest run test/integration/_i18n`; `pnpm --filter admin exec vitest run test/modules/_i18n`.

---

## FR → WP trace

| FR | WP |
| --- | --- |
| FR-001, FR-002 | WP-2, WP-3, WP-6 |
| FR-003 | WP-7, WP-8 |
| FR-004–FR-008 | WP-2 (FR-008 c: WP-6) |
| FR-010–FR-015 | WP-2, WP-3, WP-4, WP-5 (FR-015 also WP-1, WP-8) |
| FR-020–FR-026 | WP-3, WP-4 |
| FR-030–FR-039 | WP-1, WP-3, WP-4, WP-5, WP-6, WP-8 |
| FR-040–FR-044 | WP-2, WP-3, WP-4 |
| FR-050–FR-055 | WP-2, WP-6, WP-7, WP-8 |
| FR-060–FR-063 | WP-2, WP-3, WP-4 |
| FR-070, FR-071 | WP-9 |
