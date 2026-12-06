# Data model: Universal record-tab extensions

Nothing is stored. No entity, table, migration, setting or cache key is added. The "entities" are
declarations in `@endora-commerce/contracts` and in-memory state in `@endora-commerce/admin-kit`.

## 1. Record-tab host declaration (contracts, layer 1 with layer-2 fields)

One per record-tab zone, in `packages/contracts/src/admin-contributions.ts`.

| Field | Type | Layer | Meaning | Constraint |
| --- | --- | --- | --- | --- |
| `hostModule` | string | 1 | the module that renders the strip | a module id; informational and for the checks |
| `reservedIds` | readonly string[] | 1 | the host's own tab ids and every retired alias it still redirects | each matches the tab-id pattern `^[a-z][a-z0-9-]{0,31}$`; no duplicates |
| `defaultTab` | string | 1 | where an unknown or hidden `?tab=` lands | a member of `reservedIds` |
| `saveSession` | boolean | 2a | the zone props carry `saveSession: EditorSaveSessionHandle` | a type test holds it equal to `'saveSession' extends keyof AdminZoneProps<Z>` |
| `scopeLevels` | readonly `ScopeRef['level']`[] | 2b | the editor scope levels the host edits at; absent = not scoped | includes `global` when present |
| `slotForms` | readonly string[] | 2b | declared form ids whose slot fields may anchor to a contributed tab here | each is a declared form id of a field set the host renders |

`RECORD_TAB_HOSTS` maps every member of `RECORD_TAB_ZONE_NAMES` to its declaration and is typed
`satisfies Record<RecordTabZoneName, RecordTabHostDeclaration>`.

Each adopting host has a unit test asserting that its own tab constants (its tab list and its
retired aliases) equal `reservedIds`, and that its default tab equals `defaultTab`.

### Declarations at 0.115.0 (R6 to R8 may slip, OQ-2 = A)

| Zone | `hostModule` | `reservedIds` | `defaultTab` | 2a `saveSession` | 2b `scopeLevels` | 2b `slotForms` |
| --- | --- | --- | --- | --- | --- | --- |
| `opportunity.detail.tabs` | `crm` | overview, links, events, notes, messages, attachments, history | overview | — | — | — ¹ |
| `product.editor.tabs` | `catalog` | details, attributes, pricing, variants, composite, media, inventory, links, channels, seo, attachments, scopes | details | true | global, channel, channel_language | `product.edit` |
| `order.detail.tabs` | `orders` | overview, payment, delivery, comments | overview | — | — | — |
| `organization.detail.tabs` | `organizations` | overview, members, commerce, tax, sales | overview | true | — | `organization.edit` |
| `customer.detail.tabs` | `customers` | profile, activity | profile | true | — | `customer_account.edit` |
| `quote_request.detail.tabs` | `quote_requests` | overview, modify, history | overview | — | — | — |
| `project.detail.tabs` | `projects` | the ids in `project-detail/tabs.ts` | that file's `DEFAULT_TAB_ID` | — | — | — ¹ |
| `task.detail.tabs` | `tasks` | comments, attachments, history | comments | — | — | — |

A dash is a field left out of the declaration, which is how the shipped `RECORD_TAB_HOSTS` writes
"no": `saveSession` is never written as `false`.

¹ As shipped (WP-14, T101): the opportunity and project screens have declared forms
(`opportunity.edit`, `project.edit`), but render them inside one tab of their own, not around the
strip, so a contributed panel would not find the form. They list no `slotForms` until they do. This
table first listed both forms.

Retired aliases are reserved because the host redirects them: `attachments` and `scopes` on the
product editor (`REMOVED_TABS`).

## 2. Contributed record tab (contracts, unchanged shape plus one optional field)

`RecordTabDeclarationSchema` (183) keeps `labelKey` and `countLabelKey`; `id` accepts the
namespacing convention beside 183's plain ids (OQ-6 = C); layer 2b adds `scopes`.

| Field | Type | Meaning | Constraint |
| --- | --- | --- | --- |
| `id` | string | the tab's address in `?tab=` | `^(_?[a-z][a-z0-9_]*\.)?[a-z][a-z0-9-]{0,31}$`, ≤ 96 chars; recommended `<moduleId>.<localId>` (warning without it; refusal for another module's prefix) |
| `scopes` | readonly `ScopeRef['level']`[], optional | the scope levels the tab's panel supports | only on a zone whose host declares `scopeLevels`; includes `global`; a subset of the host's levels; absent = the tab renders at every scope and handles scope itself |

The contribution's other fields (`zone`, `weight`, `requiredPermission`, `match`, `component`,
`count`) are unchanged.

## 3. Zone props of the new members

| Zone | Props | Notes |
| --- | --- | --- |
| `product.editor.tabs` | `ProductEditorTabZoneProps`: `productId`, `productType` (matchable string), `scope: ScopeRef`, and with 2a `saveSession` | `productType` lets a tab narrow with `match` (for example to `configurable`) |
| `order.detail.tabs` | `OrderDetailZoneProps` (reused): `orderId` | |
| `organization.detail.tabs` | `OrganizationDetailZoneProps` (reused): `organizationId`, `saveSession` (layer 2a) | Layer 2a shipped with the zone, so the 2a-less alternative, `OrganizationDetailSalesZoneProps`, was not used for it |
| `customer.detail.tabs` | `CustomerDetailZoneProps` (reused): `customerId`, `saveSession` (layer 2a) | The 2a-less `CustomerDetailTabZoneProps` planned here never shipped: WP-12 removed it before any release |
| `quote_request.detail.tabs` | `QuoteRequestDetailZoneProps` (reused) | |
| `project.detail.tabs` | `ProjectDetailZoneProps` (reused) | |
| `task.detail.tabs` | `TaskDetailZoneProps` (reused) | |

Adding `saveSession` to a zone's props later (if 2a ships after layer 1) is an added prop, compatible
for a contributor.

## 4. Tab-anchored slot field (contracts, layer 2b)

`AdminFieldContributionSchema.anchor` gains a third variant:

| Variant | Shape |
| --- | --- |
| existing | `{ field, position: 'before' \| 'after' }` |
| existing | `{ section, position: 'start' \| 'end' }` |
| new | `{ tab, position: 'start' \| 'end' }`, where `tab` is a tab id the same module contributes to a record-tab zone whose host lists the slot's form in `slotForms` |

Layout order within the tab follows 193 §5 (weight, then module id, then key). Operator positions
apply within the tab only (193 FR-128).

## 5. In-memory state (admin-kit)

| Thing | Change | Layer |
| --- | --- | --- |
| `TabItem` (`ui/tabs.tsx`) | gains optional `module`, rendered as `data-module` on the tab button and panel | 1 |
| `RecordTabZoneItem` (hook result per tab) | gains `availableAtScope: boolean` (2b; always `true` without `scopeLevel`) and `unsaved?: string` (2a) | 2a, 2b |
| `RecordTabZoneOptions` | gains `panelKey?: string \| number` (2a) and `scopeLevel?: ScopeRef['level']` (2b); `reservedIds` stays and is unioned with the declaration's | 2a, 2b |
| `ZoneContributionInfo` | gains `tabId?: string`, set by `renderPanel` | 2a |
| `ParticipantMeta` (save-session store) | gains `tab: string \| null` | 2a |
| `SaveSessionValue` | gains `tabOf(partId): string \| null` | 2a |
| `DeclaredFormController` | gains `tabOfKey(wireKey): string \| null` | 2b |

State transitions are 180's, unchanged: a participant is registered when its panel mounts, kept
while dirty after its panel unmounts, cleared by `discardAll`, the reset key, a successful save or
its module leaving.
