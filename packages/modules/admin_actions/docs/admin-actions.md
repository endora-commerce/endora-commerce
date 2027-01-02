---
title: Admin command palette actions
description: Module-contributed action registry surfaced in the Admin Command Palette (⌘K Actions group)
---

# Admin command palette actions

A registry-backed contribution point that lets every backend module add action buttons to
the Admin UI's command palette (the `⌘K` / `Ctrl+K` modal — what the operator sees as the
**Actions** group). No action is hardcoded: every action, *New product* and *Import products*
included, is declared once in its owning module's manifest and surfaced through this registry.

The platform side is this module, `admin_actions`; the admin runtime is in the admin shell
package, `@endora-commerce/admin-shell`, under `src/lib/admin-actions/`.

## What a module declares

A module's `manifest.ts` may declare zero or more actions inline alongside its existing
`settings` and `i18n` fields:

```ts
import { defineModuleManifest } from '@endora-commerce/contracts';

export const manifest = defineModuleManifest({
  id: 'catalog',
  name: 'Catalog',
  version: '1.4.0',
  dependencies: [],
  i18n: { bundlesDir: 'i18n' },
  actions: [
    {
      id: 'new-product',
      labelKey: 'catalog.actions.newProduct.label',
      descriptionKey: 'catalog.actions.newProduct.description',
      icon: 'Plus',
      targetRoute: '/catalog/products/new',
      requiredPermission: 'catalog:write',
      keywords: ['product', 'new', 'add', 'create'],
      keywordsKey: 'actions.newProduct.keywords',
      weight: 100,
    },
  ],
});
```

Each entry MUST carry a stable `id`, a translatable `labelKey`, an `icon` from the closed
allowlist, and a `targetRoute`. Optional fields are `descriptionKey`, `requiredPermission`,
`entryApiRoute`, `keywords` (up to 10), `keywordsKey`, `weight` (default 100), and `audience`.

`keywords` are English and match in every admin language. Search words in another language
do not go into the manifest: `keywordsKey` names an entry in the module's own bundles —
relative to the module namespace, like `labelKey` — whose value is a comma-separated list,
for example `"actions.newProduct.keywords": "produkt, nowy, dodaj"` in `i18n/pl.json` and
`"product, new, add"` in `i18n/en.json`. The server resolves it in the operator's language
(falling back to English) and serves those words after the manifest's `keywords`, so a
Polish operator finds the action by a Polish word and still by an English one.

`requiredPermission` is optional in the schema and all but mandatory in practice: it must be
**the code the backend enforces on the route behind `targetRoute`**, so the palette never
advertises a 403 and never hides a screen from an operator entitled to open it. Both failures
happened — `settings/open-settings` shipped with no code at all against a `settings:read`
route, and `inventory/open-inventory` declared `catalog:write` against an `orders:read` one —
and the permission inventory could not see either, because it sweeps whether a code is
*enforced somewhere*, not whether it is enforced *here*.
`pnpm --filter backend run check:action-route-permissions` compares the two, resolving the SPA
`targetRoute` to the admin API route that gates it. Leave the field unset only when the
destination genuinely has no gate; where the screen is read-gated but the action's label
promises a write, the field cannot say both, and the disagreement is recorded in that check's
ledger rather than guessed at.

`requiredPermission` is one code or a list of codes. A list offers the action to an operator
holding **any one** of them — for a screen two codes open, either alone, such as a list that
both a reader and a handler may open:

```ts
requiredPermission: ['rfqs:read', 'rfqs:handle'],
```

An empty list is refused. `check:action-route-permissions` requires every code in a list to
open the route on its own, because an operator holding only that code is offered the action.

The check finds that route from the URL: an API path equal to the target, then the shallowest
one under it, then the closest one the module registers. That guess is wrong when the screen
is served by an API its admin path does not name. The command outbox is a tab of
`/platform/command-hooks`, but its data comes from `GET /api/v1/admin/command-outbox`. For a
screen like that, `entryApiRoute` names the admin API route the screen opens on, and the check
compares `requiredPermission` against that route alone:

```ts
{
  id: 'open-command-outbox',
  targetRoute: '/platform/command-hooks/outbox',
  requiredPermission: 'platform.command_outbox.read',
  entryApiRoute: '/api/v1/admin/command-outbox',
  // …
}
```

The value is a path under `/api/v1/admin/`, written exactly as the route registers it. The
method follows the target: `GET`, or the write verbs for a `/new` form. If no registration
answers the declared path, the check reports it rather than falling back to the guess.
Nothing reads the field at runtime. Declare it only where the guess picks the wrong route.

`audience: 'all-customers'` offers the action only to an administrator who sees every customer,
and leaves it out for one whose customer reach is restricted, such as a sales representative
limited to their assigned customers. It is the one value; the palette reads the reach on every
request, and leaves the action out when the reach cannot be read. **It hides an entry and
protects nothing: the route behind `targetRoute` has to refuse such an administrator on its
own.** A host that does not know a value, because the module is newer than the host, leaves
that action out and boots the module with its other actions.

Within-module `id` uniqueness is enforced by the manifest's Zod schema — installing a
manifest with two actions sharing an id fails the install with a clear, indexed error.

## Public surface

| Verb + Path | Purpose |
| --- | --- |
| `GET /api/v1/admin/admin-actions?language=<en\|pl>` | Returns the operator-visible action list, already filtered by the operator's permissions and the module's installed state, sorted by `(weight, locale-aware label)`, with labels and descriptions resolved into the requested language (falling back to English then to the raw key, identical to the Admin UI i18n fallback chain). Permission: any authenticated admin. |

The response carries a `meta.registryVersion` field — `MAX(version)` over the visible rows
— useful for diagnostics. The admin SPA does not poll on it; refreshes are driven by the
operator's language flip and on-mount fetch.

## How an operator sees actions

1. The operator opens the Admin UI and presses `⌘K` (or `Ctrl+K` on Windows / Linux).
2. The palette renders two groups: **Navigate** (static jump targets) and **Actions**.
3. The Actions group shows every action whose owning module is installed AND whose
   `requiredPermission` (if any) the operator's role grants — for a list, any one of its
   codes. The wildcard `*` permission held by `platform_admin` satisfies every action. An
   action with `audience: 'all-customers'` is shown only to an operator who sees every customer.
4. Typing in the search box filters across **both** groups by case-insensitive,
   diacritic-insensitive substring match against the row's label, description, and
   keywords. Polish operators can type `latwy` to match `łatwy`, English operators can
   type `import` to match `Importuj produkty`, etc.
5. Clicking a row or pressing `Enter` navigates to the action's `targetRoute` and closes
   the palette.

When no action is visible to the operator (rare; only with a no-permission role and no
modules contributing permissionless actions), the **Actions** group is hidden entirely.

## Lifecycle integration

The orchestrator install path runs `module_actions` reconciliation between the i18n
bundle install and the module's own install hook. The reconciler UPSERTs every declared
action and prunes any rows the new manifest no longer declares — install order, version
upgrades, and action removals are all idempotent. On hard-uninstall (`module:uninstall
--hard`) the reconciler deletes every action row owned by the module before the i18n
bundle removal step.

State is persisted in `module_actions` (composite PK `(module_id, action_id)`); soft-
uninstall (state → `disabled`) does NOT delete rows — it relies on the visibility read
filtering every row whose module is not effectively present, which hides the actions
while preserving them for re-enable.

That filter asks the kernel's effective-state combiner, through a probe the composition
root contributes, and it asks it for **both** presence axes: the deployment's
`module_registrations` state and the operator's activation Setting. It used to ask only
the second that way and join `module_registrations.state = 'installed'` for the first,
which meant the palette and the route gates read one question out of two sources —
disagreeing for the length of every `registryCache.refreshFromDb`, so a palette could
advertise an action whose route answered 503 and hide one the route would still serve.
The registry table is still the record for the platform axis; the palette simply no
longer reads it behind the platform's back.

## Storage shape

| Column | Type | Notes |
| --- | --- | --- |
| `module_id` | `varchar(64)` | Part of PK. |
| `action_id` | `varchar(64)` | Part of PK. |
| `label_key` | `varchar(255)` | i18n key resolved at read time. |
| `description_key` | `varchar(255) NULL` | Optional. |
| `icon` | `varchar(64)` | One of the closed-allowlist names. |
| `target_route` | `varchar(255)` | Admin route. |
| `required_permission` | `varchar(64) NULL` | Permission code, any notation. |
| `keywords` | `jsonb` | Array of strings. |
| `keywords_key` | `varchar(255) NULL` | i18n key of the per-language search words, resolved at read time. |
| `audience` | `varchar(32) NULL` | `all-customers`, or `NULL` for an action offered by permission alone; any other value hides the action. |
| `weight` | `integer` | Sort key (default 100). |
| `version` | `bigint` | Per-row sequence; bumped on every UPSERT. |
| `installed_at`, `updated_at` | `timestamptz` | Row metadata. |

There is no foreign key on `module_id` — modules are filesystem-driven and
`module_registrations` is the registry of record. Cleanup is enforced by the
hard-uninstall path of the reconciler, mirroring the `translation_bundles`
choice.

## Recommended weight bands

Weights are advisory but reviewers expect new actions to land in the appropriate band:

| Band | Use case |
| --- | --- |
| 0–99 | Reserved for the platform shell. |
| 100–199 | Primary creation (e.g., New product, New page, New post). |
| 200–299 | Secondary creation / configuration entry points. |
| 300–399 | Workflow / inbox actions. |
| 400–499 | Less-frequent navigation / utilities. |
| ≥ 500 | Rarely-used actions; sink to the bottom. |

## Icon allowlist

Allowed icon names are an enum in `packages/contracts/src/admin-actions.ts`. Adding a new
icon is a one-line PR that edits both the enum and the admin design system's `icon-map.ts`
(`@endora-commerce/admin-kit`, `src/lib/admin-actions/icon-map.ts`).

## Which actions exist

The action set is the union of the `actions` arrays in the manifests of the modules your
instance has installed, so it differs from one instance to the next and this page does not
list it. The first release seeded ten actions across nine modules; many more modules declare
actions today. To see the set an instance actually serves, call
`GET /api/v1/admin/admin-actions` as an operator holding `*`, or search the module manifests
for `actions:`.
