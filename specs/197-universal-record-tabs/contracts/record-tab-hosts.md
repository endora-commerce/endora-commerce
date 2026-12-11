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

## RT7a — Tab ids (widens 183's `recordTabIdRe` for contributions; OQ-6 = C, owner 2026-12-04)

| Kind | Pattern | Example |
| --- | --- | --- |
| Host-owned id (`reservedIds`, `defaultTab`) | `^[a-z][a-z0-9-]{0,31}$` (plain) | `details`, `stage-history` |
| Contributed id, recommended convention | `<moduleId>.<localId>`: `^_?[a-z][a-z0-9_]*\.[a-z][a-z0-9-]{0,31}$` | `quote_requests.notes` |
| Contributed id, accepted | the schema's `^(_?[a-z][a-z0-9_]*\.)?[a-z][a-z0-9-]{0,31}$`, ≤ 96 chars | `tasks` (pre-convention) |

- `<moduleId>` is the contributing module's registry key (`moduleIdRe`). The schema checks only the
  shape; `check:admin-zones` warns on an id without the own-module prefix
  (`record-tab-id-not-namespaced`) and refuses a dotted id with another module's prefix
  (`record-tab-id-foreign-prefix`).
- `.`, `_` and `-` are RFC 3986 unreserved, so `URLSearchParams` writes the id unencoded. `:` was
  rejected: it serialises as `%3A`.
- Origin is visible whatever the id: the hook item's `module` (the registry key, D-142), a
  `data-module="<moduleId>"` attribute the kit puts on the contributed tab button and its panel
  (`TabItem` gains an optional `module`, which `Tabs` renders as that attribute), and the check's
  listing of every record-tab contribution as zone, tab id and module.
- `tasks`' `tasks` on `opportunity.detail.tabs` predates the convention, keeps its id and is the one
  known `record-tab-id-not-namespaced` warning; it is not allow-listed.

```ts
recordTabComponent('quote_request.detail.tabs', () => import('./zones/QuoteNotesTab.js'), {
  tab: { id: 'quote_notes.notes', labelKey: 'recordTab.label' },
  weight: 100,
  requiredPermission: 'quote_notes:read',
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
- a reserved id and a duplicate id are not drawn;
- the contributed tab button and panel carry `data-module="<test module>"`.

## RT15 — `check:admin-zones` (extends RT6)

| Finding | Severity | Reports |
| --- | --- | --- |
| `record-tab-zone-wrong-renderer` | refusal | a member of `RECORD_TAB_ZONE_NAMES` named in `<AdminZone name=…>` or `useAdminZone(…)` |
| `record-tab-id-reserved` | refusal | a `recordTabComponent` whose literal `tab.id` is in the zone's `reservedIds` |
| `record-tab-id-duplicate` | refusal | two `recordTabComponent`s to one zone with one literal `tab.id` |
| `computed-tab-id` | refusal | a `tab.id` that is not a string literal |
| `record-tab-id-not-namespaced` | warning | a contributed `tab.id` with no `.` (does not follow `<moduleId>.<localId>`); exit status unaffected |
| `record-tab-id-foreign-prefix` | refusal | a dotted `tab.id` whose prefix is not the contributing module's id |

The read disclosure gains the number of record-tab contributions and host declarations read, and
the report lists every record-tab contribution as zone, tab id and module. Each
finding has a red proof (`specs/conventions/check-estate.md`). The registered-bundles test
(`backend/test/unit/_i18n/registered-bundles-shape.test.ts`) holds every `labelKey` and
`countLabelKey` to both shipped languages of the contributor's bundle.

**Amendment 2026-12-09 (`specs/209-quote-led-crm/contracts/admin-surfaces.md` §2–§4, R-11):**
**RT16** — a record tab may declare `available` (`recordTabComponent(…, { available })`), a chunk
`(props, signal) => Promise<boolean>` imported only for a tab that passed presence, permission,
`whenSetting` and `match`, run once per props value; the tab is drawn only after `true` (pending,
`false` or a rejection: not drawn, no error, a development warning on rejection, no count read),
and a `?tab=` naming it opens `defaultTab` with the address unchanged (RT12). **RT17** —
`recordTabForward(toZone, { from, resolve, … })` draws, after `toZone`'s own tabs, the visible tabs
of record-tab zone `from` with the props `resolve` derives (`null` → none), each judged by its own
gates and `match` against those props, counted and rendered with them and carrying its own
`data-module`; the forward's own gates apply first, reserved and duplicate ids are dropped as
today (a forwarded tab never displaces a direct one), and a forward of a forward is ignored.
Every gated contribution also takes `whenSetting: { code, equals }` (a boolean setting declared
`surfaceFlag: true`; a flag the session lacks hides it). RT15 gains `record-tab-forward-unreadable`,
`record-tab-forward-wrong-zone` and `whenSetting-undeclared` (refusals), and the report lists each
forward as zone ← from and module.
