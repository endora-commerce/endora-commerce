# Implementation Plan: Operator-editable module translations

**Branch**: `spec/module-translation-overrides` | **Date**: 2026-12-09 | **Spec**: `spec.md`
**Input**: `spec.md` (every OQ ruled, 2026-12-09), `research.md`, `data-model.md`, `contracts/`.
**Target**: release **0.115.0**, freeze Sunday 2026-12-13. Phase 1 is committed; phases 2 and 3 are
planned to run in parallel and ship if they merge before the freeze (§ *Release cut*).

## Summary

`_i18n` gains an override layer over the module bundles: instance and per-channel overrides in one
platform-global table, overlay override files, every enabled language, CLDR plural groups, and closed
tag placeholders for formatted messages. The per-string database probe in `I18nService.translate` is
replaced by in-process snapshots invalidated over Redis. The admin gets **Settings → Translations**;
the storefront gets the override delta for its language and channel, merged on the server and passed
to client components. Nothing new is depended on.

## Technical context

- **Language/runtime**: TypeScript 5 strict, Node ≥ 22.22.2 (full ICU — `Intl.PluralRules` for every
  CLDR language), React 19, Next.js 15.
- **Storage**: PostgreSQL via MikroORM; two new `_i18n` tables (`data-model.md`). Redis pub/sub for
  cross-process invalidation; Next data cache + tag revalidation on the storefront.
- **Testing**: vitest — co-located module tests (`specs/106-module-owned-tests/`), backend
  integration under `backend/test/integration/_i18n/`, `admin/test/`, `storefront/test/`.
- **Scale**: ~18,200 platform keys and ~2,000 storefront keys per language; overrides from tens to
  ~20,000 per fully translated extra language; any number of channels.
- **Constraints**: no new runtime dependency; no database read per translated string; storefront
  pages keep their rendering mode; `_i18n` stays non-deactivatable.

## Constitution Check

| Principle | Verdict |
| --- | --- |
| I Modular (NN) | **Pass.** One owner (`_i18n`). Overlays contribute through a declared manifest field. Other modules learn of changes only through the `i18n.translations.changed` event and the additive port; `admin_actions` subscribes, `_i18n` does not know it. Senders that pass a channel do so through the published port |
| II API-first | **Pass.** WP-1 lands every schema in `packages/contracts` before a route or a screen uses it; the format toolkit is pure and shared |
| III TDD (NN) | **Pass (planned).** Every task list in `tasks.md` starts with failing tests; every FR maps to a test task (FR column) |
| IV Minimal deps | **Pass.** No dependency: ICU rejected, the tag parser is hand-written over a three-name grammar, compression stays in the reverse proxy (§ *Compression*), the CSV codec is reused |
| VII Performance/SEO | **Pass.** Fewer queries than today; ETag on the admin bundle; storefront pages stay SSR/SSG, delta only |
| VIII English | **Pass.** Artefacts in English; Polish only as user-facing text and the Polish upgrade notes |
| IX UI reuse | **Pass.** List, filter, side panel and form primitives from `@endora-commerce/admin-kit`; a designer pass is a WP-4 task before the build |
| XI Tenancy (NN) | **Pass.** Platform-global tables with the reason recorded (instance configuration; the channel is a reference, not a tenant). `check-entity-tenant-classification` sees `@GlobalEntity()` |
| XII Channel scoping (NN) | **Pass.** Channel wording is read only on the channel the middleware resolved and access-checked; a null channel resolves to instance wording, never another channel's; cross-channel tests in WP-2, WP-6, WP-7 |
| XIII Command Bus (NN) | **Pass.** Six Commands (§ *Commands*); status re-derivation is a reconciler write with `command-coverage-ignore` and its reason |
| XIV Extensibility | N/A — no host field added |
| XV Untouched core | **Pass.** Overlays override wording through data files, not by editing core |
| XVI Palette | **Pass.** One action in `_i18n`'s manifest (WP-4) |
| XVII Toggleable (NN) | **Pass.** Off modules' keys hidden and refused, overrides kept; overlay files follow overlay presence; off-state tests in WP-2 and WP-3 |

**Complexity Tracking**: no entry. No new dependency, no new module, no new package.

## Project structure (touched areas)

```text
packages/contracts/src/
  translation-messages.ts        # WP-1: parser, validator, plural, renderers (pure)
  translation-overrides.ts       # WP-1: Zod schemas for every route in contracts/http-api.md
  modules.ts                     # WP-1: i18n.overridesDir
  platform-language.ts           # WP-1: TranslationLanguageSchema, translationLanguageOf
packages/modules/_i18n/
  src/manifest.ts                # WP-2 (error codes, overridesDir refusal), WP-3 (permissions), WP-4 (action, admin entry)
  src/migrations/                # WP-2 (translation_overrides), WP-7 (catalogue snapshots)
  src/backend/entities/          # WP-2, WP-7
  src/backend/services/          # WP-2 resolver/snapshot/delta/languages/overlay files/status;
                                 # WP-3 catalogue query, commands; WP-7 storefront; WP-9 csv, renames
  src/backend/routes.admin.ts    # WP-2 (bundle route, languages); new routes.translations.ts (WP-3),
                                 # routes.storefront.ts (WP-7), routes.translations-csv.ts (WP-9)
  src/admin/                     # WP-4: new admin subpath, Settings → Translations
  i18n/{en,pl}.json              # WP-2, WP-3, WP-4, WP-7, WP-9 (append-only; rebase conflicts are mechanical)
  docs/                          # WP-4 (operator page), WP-2 (developer: overlay files, format)
packages/platform/src/kernel/i18n/request-language.ts   # WP-2
packages/admin-kit/src/i18n/                            # WP-5
packages/admin-shell/src/                               # WP-5 (language picker)
packages/modules/*/src/admin/  (≈16 plural call sites)  # WP-5
packages/modules/admin_actions, customer_notifications, cms (contact form), quote_requests  # WP-6
storefront/lib/i18n/, storefront/app/layout.tsx, storefront/app/api/i18n/catalogue/  # WP-8
deploy/nginx.example.conf, .warden/nginx/api/default.conf                            # WP-2
docs/docs/upgrading-an-instance/0.115.0.md + docs/i18n/pl/…/0.115.0.md               # each WP its own section
```

## Work packages and parallel delivery

| WP | Scope | Depends on | Phase |
| --- | --- | --- | --- |
| **WP-1** (#2417) | Contracts and the message-format toolkit; `carts` plural rename; bundle tag/group CI rule | — | 1 |
| **WP-2** (#2418) | Backend core in `_i18n`: table, resolver layers, channel delta, snapshot cache + Redis, enabled languages, request-language widening, overlay override files, status derivation, ETag, nginx gzip | WP-1 | 1 |
| **WP-3** (#2419) | Editor API: list/entry/summary queries, Commands, permissions, error codes | WP-2 | 1 |
| **WP-4** (#2420) | Admin screen **Settings → Translations**, palette action, operator docs | WP-1 (builds against contracts), merges after WP-3 | 1 |
| **WP-5** (#2421) | Admin kit: `tPlural`, `tRich`, wider language types, language picker; migrate admin plural call sites | WP-1; the picker merges after WP-2 | 1 |
| **WP-6** (#2422) | Backend consumers: channel passed by out-of-request senders, palette cache invalidation, backend plural/rich | WP-2 | 1 |
| **WP-7** (#2423) | Storefront surface on the backend: delivery endpoint, catalogue pull + snapshot, tag revalidation, storefront rows in the editor API | WP-3 | 2 |
| **WP-8** (#2424) | Storefront app: catalogue route, override provider for server and client, `tPlural`/`tRich`, `richText` folded in | WP-1 (builds against contracts), merges after WP-7 | 2 |
| **WP-9** (#2425) | CSV export/import and `renames.json` | WP-3 (storefront rows once WP-7 is in) | 3 |

**Waves** (at most five sessions at once):

1. **Wave 1** — WP-1 alone; small, target merge Thursday 2026-12-10 morning.
2. **Wave 2** (from WP-1's merge) — WP-2, WP-4 (screen against the contract with mocked API), WP-5,
   WP-8 (storefront against the contract with a mocked endpoint). Four sessions.
3. **Wave 3** (from WP-2's merge) — WP-3, WP-6. WP-4 and WP-5 rebase.
4. **Wave 4** (from WP-3's merge) — WP-7, WP-9; WP-4 merges; WP-8 merges after WP-7.

File overlap is limited to `_i18n/src/manifest.ts` and `_i18n/i18n/{en,pl}.json` (append-only per WP)
and the two upgrade-note files (one section per WP). Each WP branches from `origin/master` after its
dependency merges, never stacks on an unmerged branch (stacked-PR stranding).

## Release cut for 0.115.0

- **Realistic (committed)**: WP-1, WP-2, WP-3, WP-4, WP-5, WP-6 — phase 1 complete: admin and API
  wording, channel scope, every enabled language, plurals, formatting, status report.
- **Stretch**: WP-7 + WP-8 (phase 2, storefront) — feasible only if WP-3 merges by Friday
  2026-12-11; WP-8 is built in wave 2 so that only WP-7 sits on the critical path.
- **Stretch, least likely**: WP-9 (phase 3). It is independent of phase 2 and can be dropped without
  touching anything else.
- The critical path is WP-1 → WP-2 → WP-3 → WP-7 → WP-8. WP-2 is the largest package and its own risk;
  if it slips past Thursday night, phase 2 moves to 0.116.0.
- D-198 keeps the contract and integration suites off pull requests: before the release PR, the
  backend suite is dispatched once on `master` with every merged WP in.

**OQ-10 (new, owner)**: OQ-5 ruled storefront and admin in the same release. If WP-7/WP-8 miss the
freeze, does phase 1 ship alone in 0.115.0 (storefront in 0.116.0), or is the whole feature held?
**Recommendation: ship phase 1 alone** — it is complete and useful on its own (admin, API replies,
e-mails), and its breaking changes are better taken in 0.115.0 than carried.

## Cache design

| Cache | Where | Key | Fill | Invalidation |
| --- | --- | --- | --- | --- |
| Instance snapshot + catalogue | each backend process | `language` | `translation_bundles` rows of the shipped language (or none) + overlay files + instance override rows, merged; plural groups expanded; catalogue derived | Redis `b2b:_i18n:translations-changed` (instance scope, that language); reconcile; module-state change (`InProcessCacheRegistry`, `invalidateOnModuleStateChange: true`); 5 s TTL only while the subscriber is down; generation counter |
| Channel delta | each backend process | `(language, channelId)` | channel override rows | same Redis channel (that channel); sales-channel lifecycle events |
| Enabled languages | each backend process | — | `LanguageReadPort.listActive()` | `languages.changed` in the writing process, which then publishes `{ languages: true }` on the same Redis channel so every other process re-reads; a read of a set older than 30 s re-reads it in the background (backstop for a missed message) |
| Admin bundle | browser | URL + `ETag` | `GET /api/v1/admin/i18n/bundles` | ETag `"<lang>.<bundleVersion>.<overrideRevision>"`, `no-cache` → 304 |
| Storefront delta | Next data cache per storefront server | URL (`language`, `salesChannel`) | `GET /api/v1/i18n/storefront-overrides` | tags `i18n:storefront:<lang>` (instance change) and `i18n:storefront:<lang>:<channel>` (channel change) posted by `StorefrontRevalidator`; `revalidate: 300` bounds other replicas |
| Palette | `admin_actions` per process | `language` | as today | `i18n.translations.changed` with `scope: instance` |

Lookup cost: two map reads (delta, then snapshot) and the English chain on a miss; zero queries. The
`select max(version)` probe is removed (the test that pins the reconcile's placement,
`test/unit/_i18n/reconcile-timing.test.ts`, is kept green).

## Compression — the open measurement, settled from the tree

The admin calls the API origin directly (`packages/admin-kit/src/lib/api-client.ts`,
`VITE_API_BASE_URL`), so the bundle is served by the **API** virtual host, not by `admin/nginx.conf`
(which gzips JSON but only serves the SPA's static files). The shipped reverse-proxy template
`deploy/nginx.example.conf` has no `gzip` directive in the API `server` block, the dev proxy
`.warden/nginx/api/default.conf` neither, and Fastify registers no compression plugin. nginx's
`gzip_types` default is `text/html` only, so even a host `nginx.conf` with `gzip on;` leaves
`application/json` uncompressed. **Conclusion: on the reference deployment the admin downloads the
bundle uncompressed — ~1.2 MB per language (English gzips to 262 KB).**

**Decision (WP-2):** add `gzip on; gzip_vary on; gzip_min_length 1024; gzip_types application/json;`
to the API block of `deploy/nginx.example.conf` and `.warden/nginx/api/default.conf`, and tell
operators in the upgrade note. Rejected: `@fastify/compress` (a new dependency and compression CPU in
the Node process for every JSON reply, which the proxy does better). The ETag makes the common case —
an unchanged bundle — a 304 regardless.

## Migrations

| WP | Module | Migration | Contents |
| --- | --- | --- | --- |
| WP-2 | `_i18n` | `migration:new` "translation overrides" | `translation_overrides`, its indexes and checks, `translation_overrides_revision_seq` |
| WP-3 | `_i18n` | `migration:new` "translation override editor" | `translation_overrides.base_forms_at_save` (jsonb, null); the one-row counter `translation_override_revision`, seeded from the sequence, which it drops |
| WP-7 | `_i18n` | `migration:new` "translation catalogue snapshots" | `translation_catalogue_snapshots` |

Each: `pnpm --filter backend run composer:generate` and commit the regenerated registry in the same
PR (an unregistered migration silently does not run). No backfill.

## Commands

`i18n.translation_override.set`, `.reverted` (instance), `.reset` (channel), `.reviewed`, `.deleted`
(orphan) — WP-3; `.imported`, `.renamed` (system) — WP-9. Each records surface, namespace, key,
language, `salesChannelId`, and the full row before and after, forms included, with `changedFields`
in `stateAfter`.

- `.set` writes, beside `base_hash`, the inherited text it was taken from in `base_forms_at_save`;
  `.reviewed` re-records both. The entry route serves `previousBase` of a `base_changed` override
  from that column — the audit trail is never read back for it.
- Each Command bumps the override revision (`translation_override_revision`, one row) inside its own
  transaction, so the revision commits with the rows; the snapshot reads the counter and the instance
  rows in one statement, so a fill never pairs rows from before a write with that write's revision.
  The cross-process message is published after the commit.
- An instance write re-derives the channel overrides of the same key and language beneath it.

## Contract changes (WP-1 first)

Listed in `contracts/`. Summary: `TranslationLanguageSchema` and `translationLanguageOf`; the format
toolkit; all editor, storefront-delivery and CSV schemas; `i18n.overridesDir`; the widened bundle and
preference schemas (breaking, below); `AdminI18nTranslatePort` additions (additive); the
`i18n.translations.changed` event name and payload. Every PR touching a package carries a changeset
(`specs/conventions/release-intent.md`).

## Breaking changes and 0.115.0 upgrade-note text

Each entry goes into `docs/docs/upgrading-an-instance/0.115.0.md` and the Polish
`docs/i18n/pl/docusaurus-plugin-content-docs/current/upgrading-an-instance/0.115.0.md`, in the
audience section named, **by the WP that ships it**; the issue of that WP carries the
`breaking change` label.

**B-1 — Admin language is no longer limited to English and Polish (WP-2, API clients and
integrators).**

> EN: `GET /api/v1/admin/i18n/bundles` and `PATCH /api/v1/admin/me/preferred-language` accept any
> language enabled on the Languages screen, as a lower-case language code (`de`, `cs`), not only `en`
> and `pl`; the responses' `language` and `preferredLanguage` can carry such a code. A client that
> treats these fields as `en` or `pl` must accept any language code. A language that is not enabled is
> refused as before.
>
> PL: `GET /api/v1/admin/i18n/bundles` i `PATCH /api/v1/admin/me/preferred-language` przyjmują każdy
> język włączony na ekranie Języki, jako małoliterowy kod języka (`de`, `cs`), a nie tylko `en` i
> `pl`; pola `language` i `preferredLanguage` w odpowiedziach mogą zawierać taki kod. Klient, który
> zakłada, że te pola mają wartość `en` albo `pl`, musi przyjmować dowolny kod języka. Język, który nie
> jest włączony, jest odrzucany jak dotąd.

**B-2 — Replies follow every enabled language (WP-2, API clients).**

> EN: A buyer or API request whose `Accept-Language` names an enabled language other than English
> or Polish now gets module wording and error replies in that language where an operator has
> translated the message, and in English otherwise. Before, such requests were answered in the sales
> channel's default language or in English. Replies that take labels from a module's own records —
> for example project stages or custom field options — are still answered in English or Polish in
> this release.
>
> PL: Żądanie kupującego lub klienta API, którego `Accept-Language` wskazuje włączony język inny niż
> angielski i polski, dostaje teraz teksty modułów i komunikaty błędów w tym języku tam, gdzie
> operator przetłumaczył komunikat, a w pozostałych miejscach po angielsku. Wcześniej takie żądania
> dostawały odpowiedź w domyślnym języku kanału sprzedaży albo po angielsku. Odpowiedzi, które biorą
> etykiety z rekordów modułu — na przykład etapy projektów albo opcje pól niestandardowych — w tym
> wydaniu nadal są po angielsku albo po polsku.
>
> *Narrowed during WP-2:* `request.responseLanguage()` still answers a shipped language, because the
> modules reading it pick labels from their own records; widening it is #2437.
>
> *Widened by #2437:* `request.responseLanguage()` answers any enabled translation language, and the
> last sentence of B-2 in the 0.115.0 notes now names what is still English or Polish. Those sites
> carry an explicit wrapper; `git grep -n 'supportedLanguageOf(await request.responseLanguage())'`
> lists what remains, and #2437 tracks it.

**B-3 — Admin kit language types widen (WP-5, module and overlay authors).**

> EN: In `@endora-commerce/admin-kit`, `useTranslation().language`, `TranslationProvider`'s
> `language` and the language helpers are typed as a language code (`string`), no longer as
> `'en' | 'pl'`. Code that switches on the two values must handle any code — usually by falling back
> to English. Use the new `tPlural` for counted sentences instead of calling `Intl.PluralRules`
> yourself: it selects the form with the rules of the language that actually answers.
>
> PL: W `@endora-commerce/admin-kit` `useTranslation().language`, właściwość `language` komponentu
> `TranslationProvider` i pomocnicze funkcje językowe mają typ kodu języka (`string`), a nie
> `'en' | 'pl'`. Kod, który rozróżnia tylko te dwie wartości, musi obsłużyć dowolny kod — zwykle
> przechodząc na angielski. Do zdań z liczbą używaj nowej funkcji `tPlural` zamiast samodzielnie
> wywoływać `Intl.PluralRules`: wybiera ona formę według reguł języka, który faktycznie udziela
> odpowiedzi.

**B-4 — Storefronts with their own root layout must add the translation provider (WP-8,
storefronts).**

> EN: Storefront texts edited by an operator reach client components through
> `TranslationOverridesProvider`, rendered in `app/layout.tsx`. A storefront that replaced the root
> layout must render it around its children, passing the result of `loadTranslationOverrides()`;
> without it, client components show the shipped texts while server components show the operator's.
> `tForLocale` keeps its signature.
>
> PL: Teksty sklepu zmienione przez operatora docierają do komponentów klienckich przez
> `TranslationOverridesProvider` renderowany w `app/layout.tsx`. Sklep, który zastąpił główny layout,
> musi otoczyć nim swoją zawartość, przekazując wynik `loadTranslationOverrides()`; bez tego
> komponenty klienckie pokazują teksty dostarczone z wydaniem, a serwerowe — teksty operatora.
> `tForLocale` zachowuje swoją sygnaturę.

**Not breaking, still in the note (each WP its own section):** the new Translations screen and its
permission codes `translations:read` / `translations:write`, which no existing role holds — grant
them (WP-3/WP-4, operators); `i18n.overridesDir` for overlay modules and the tag syntax for module
bundles (WP-1/WP-2, module and overlay authors); the reverse-proxy gzip lines (WP-2, operators
running their own nginx); the `carts` plural key rename `minicart.item_count_one/_other` →
`minicart.item_count.one/.other` (WP-1, only for an overlay that overrode it).

## Risks

| Risk | Mitigation |
| --- | --- |
| WP-2 is the critical path and the largest WP | split already: commands/queries in WP-3, consumers in WP-6; WP-2 starts the hour WP-1 merges |
| `nulls not distinct` needs PostgreSQL 15 | WP-2 reads the floor from `deploy/compose*.yml`/CI and uses two partial unique indexes if lower |
| Plural call-site migration (WP-5) misses a site | WP-5 adds a lint rule refusing `Intl.PluralRules` in admin sources outside the kit |
| Removing the per-call version probe makes a stale snapshot possible | Redis signal + TTL fallback + generation counter; a two-composition integration test |
| A generated artefact left stale (registry, package manifest for `_i18n`'s new `./admin` subpath) | each WP's verification runs `composer:generate`, `manifests:generate`, `pnpm install --lockfile-only` and checks a clean diff |
