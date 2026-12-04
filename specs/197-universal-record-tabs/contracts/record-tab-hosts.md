# Contract: record-tab hosts (layer 1)

Normative for `@endora-commerce/contracts` (`src/admin-contributions.ts`) and
`@endora-commerce/admin-kit` (`./zones`, `./contributions`). It extends
`specs/183-record-tab-contributions/contracts/record-tab-zone.md` (RT1 to RT6), which stays in
force except where a section below says it replaces one. Numbering continues from RT6.

## RT7 — The host declaration (replaces RT3's `reservedIds` as the source of truth)

```ts
export interface RecordTabHostDeclaration {
  /** The module that renders the strip. */
  readonly hostModule: string;
  /** The host's own tab ids and every retired alias it still redirects. Never a contributed id. */
  readonly reservedIds: readonly string[];
  /** Where an unknown or hidden `?tab=` lands. A member of `reservedIds`. */
  readonly defaultTab: string;
  // Layer 2 fields: contracts/record-tab-participation.md P1.
}

export const RECORD_TAB_ZONE_NAMES = [
  'opportunity.detail.tabs',
  // one member per adopted host, added in that host's merge request
] as const satisfies readonly AdminZoneName[];

export const RECORD_TAB_HOSTS = {
  'opportunity.detail.tabs': {
    hostModule: 'crm',
    reservedIds: ['overview', 'links', 'events', 'notes', 'messages', 'attachments', 'history'],
    defaultTab: 'overview',
  },
  // …
} as const satisfies Record<RecordTabZoneName, RecordTabHostDeclaration>;
```

- A member without a declaration, or a declaration without a member, is a `tsc` error.
- `RECORD_TAB_ZONE_NAMES` keeps its name, its element type and its existing member.
- A host adds a reserved id in the merge request that adds or retires one of its tabs.

## RT7a — Tab ids (replaces 183's `recordTabIdRe` for contributions; OQ-6 = B, owner 2026-12-04)

| Kind | Pattern | Example |
| --- | --- | --- |
| Host-owned id (`reservedIds`, `defaultTab`) | `^[a-z][a-z0-9-]{0,31}$` (plain, no `.`) | `details`, `stage-history` |
| Contributed id | `^_?[a-z][a-z0-9_]*\.[a-z][a-z0-9-]{0,31}$`, ≤ 96 chars: `<moduleId>.<localId>` | `tasks.tasks`, `quote_requests.notes` |
| Legacy id (`tab.legacyIds`) | host-owned pattern | `tasks` |

- `<moduleId>` is the contributing module's registry key (`moduleIdRe`). The schema checks the
  shape; `check:admin-zones` checks that the prefix is the contributing module
  (`record-tab-id-not-namespaced`); the kit, which knows the registry key, does not draw a mismatched
  contribution and warns in development.
- `.`, `_` and `-` are RFC 3986 unreserved, so `URLSearchParams` writes the id unencoded. `:` was
  rejected: it serialises as `%3A`.
- A plain host id and a dotted contributed id are never equal, so `reservedIds` collisions cannot
  happen; the check still refuses a legacy id that a host reserves.

```ts
recordTabComponent('opportunity.detail.tabs', () => import('./zones/OpportunityTasksTab.js'), {
  tab: {
    id: 'tasks.tasks',
    legacyIds: ['tasks'],          // addressed as ?tab=tasks before 0.115.0
    labelKey: 'recordTab.label',
    countLabelKey: 'recordTab.countLabel',
  },
  count: () => import('./zones/opportunity-task-count.js'),
  weight: 100,
  requiredPermission: 'tasks:read',
});
```

## RT8 — Naming (replaces RT1's naming sentence)

`<host>.<screen>.tabs`, from the host's own word for the screen: `.detail.tabs` for a detail
screen, `product.editor.tabs` for the product editor. One member per host screen (Z13).

## RT9 — The hook (extends RT3)

```ts
const contributed = useRecordTabZone('order.detail.tabs', zoneProps, {
  // optional: extra ids the host reserves beyond its declaration
  reservedIds?: readonly string[],
  fallback?: ReactNode,
});
```

- The effective reserved set is `RECORD_TAB_HOSTS[zone].reservedIds` ∪ `options.reservedIds`.
- The result gains `canonicalIdOf(id: string): string | null`: the namespaced id of the visible
  contribution that declares `id` in `legacyIds`, else `null`.
- Everything else of RT3, RT4 and RT5 holds: `tabs` is synchronous and already filtered by both
  presence axes, `requiredPermission` and `match`; counts load lazily per visible tab;
  `renderPanel(id)` wraps the panel in the error boundary, the contribution context, `Suspense` and
  `section` chrome, and returns `null` for an id not in `tabs`.

## RT10 — Host adoption (the one-merge-request recipe)

A host adopts layer 1 with:

1. one member in `AdminZoneNameSchema` and `RECORD_TAB_ZONE_NAMES`, with its doc comment;
2. one entry in `AdminZonePropsMap` (a reused props interface where one fits);
3. one entry in `RECORD_TAB_HOSTS`;
4. one `useRecordTabZone('<member>', props)` call in the host screen, with memoised props;
5. one splice of `contributed.tabs` into its `RecordTabs` items, at its slot (RT11), and
   `contributed.renderPanel(activeTab)` in its body when the active tab is not one of its own;
6. `?tab=` handling (RT12) if the screen does not have it;
7. a unit test asserting its own tab constants equal its declaration (data-model §1), and the host
   test of RT14.

It changes no file of the kit and names no contributing module.

## RT11 — Placement

- The host splices the contributed run once (OQ-3 = A, owner 2026-12-04). Contributions order by
  `weight`, then module id (183 FR-005).
- Default slot: after the host's content tabs and before its audit-trail tab (*History*,
  *Activity*), which stays last; last when the host has none.

| Host | Slot |
| --- | --- |
| `product.editor.tabs` | after `seo` (last) |
| `order.detail.tabs` | after `comments` (last) |
| `organization.detail.tabs` | after `sales` (last) |
| `customer.detail.tabs` | between `profile` and `activity` |
| `opportunity.detail.tabs` | unchanged: after `events`, before `notes` (183 FR-010) |
| `quote_request.detail.tabs` | between `modify` and `history` |
| `project.detail.tabs` | before `history` |
| `task.detail.tabs` | between `attachments` and `history` |

## RT12 — Address

- The host reads `?tab=<id>`. An id that is in its own tabs or in `contributed.tabs` is selected;
  any other id opens `defaultTab` and the address is left alone (183 RT5).
- Selecting a tab replaces the history entry and keeps the other query parameters (the product
  editor's `?scope=` and friends) and the navigation state.
- **Legacy ids.** When `?tab=` holds an id for which `contributed.canonicalIdOf(id)` is not `null`,
  the host rewrites the address to the canonical id with `replace`, keeping every other parameter and
  the navigation state, as the product editor does for `REMOVED_TABS`. The host never spells the
  contributing module's id. A legacy id of a contribution that is not drawn opens `defaultTab`.
- The default tab may be the bare address (organization, customer, project) or explicit; each host
  keeps what it does today. The order and quote request screens move from local state to this rule.
- A selected contributed tab that leaves `contributed.tabs` (activation re-read, `match` no longer
  agreeing) falls back to `defaultTab` on the next render.

## RT13 — Writes in layer 1

A layer-1 panel does not stage. Each write is immediate, through a route of its own module gated by
`requireAdmin('<its code>')`, and runs through `CommandBus.run`. Its section shows `ImmediateBadge`
(`@endora-commerce/admin-kit/components`). The host's Save, unsaved count and guard ignore it.

## RT14 — Host test (each adoption)

A test-only module of the host's test tree contributes one tab with a count and proves:

- the tab is drawn at the host's slot, ordered by weight with a second test-only tab;
- it is absent, with no chunk and no count request, when the module is off on either axis and when
  the permission is missing;
- `?tab=<id>` selects it on first paint; while hidden, the default tab opens and the address is
  unchanged;
- a duplicate id and a wrongly prefixed id are not drawn;
- for a host with a migrated contribution (`crm`): `?tab=<legacy>` selects the tab and the address is
  replaced with the canonical id (history length unchanged).

## RT15 — `check:admin-zones` (extends RT6)

| Finding | Refuses |
| --- | --- |
| `record-tab-zone-wrong-renderer` | a member of `RECORD_TAB_ZONE_NAMES` named in `<AdminZone name=…>` or `useAdminZone(…)` |
| `record-tab-id-duplicate` | two `recordTabComponent`s to one zone with one literal `tab.id` |
| `computed-tab-id` | a `tab.id` or `legacyIds` entry that is not a string literal |
| `record-tab-id-not-namespaced` | a contributed `tab.id` whose prefix before `.` is not the contributing module's id, or that has no `.` |
| `record-tab-legacy-id-conflict` | a `legacyIds` entry in the host's `reservedIds`, or declared by two contributions to one zone |

The read disclosure gains the number of record-tab contributions and host declarations read. Each
finding has a red proof (`specs/conventions/check-estate.md`). The registered-bundles test
(`backend/test/unit/_i18n/registered-bundles-shape.test.ts`) holds every `labelKey` and
`countLabelKey` to both shipped languages of the contributor's bundle.
