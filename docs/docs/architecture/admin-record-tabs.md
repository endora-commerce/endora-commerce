---
title: Admin record tabs
description: How a module adds a whole tab to another module's record screen in the admin, what the screen then guarantees about placement, presence and the address, and when the tab joins the screen's one Save or declares its scopes.
sidebar_label: Admin record tabs
---

# Admin record tabs

The product editor, an order, an organization, a customer, an opportunity, a quote request, a
project and a task are each shown on one admin screen with a strip of tabs. Another module can add
a **whole tab** to that strip: its own label, an optional count beside the label, and a panel with
whatever the module wants to show there. A logistics module can add a *Logistics* tab to the
product editor, and a warranty module a *Warranty claims* tab to the order, without editing the
catalog or the orders module. That is how the core stays untouched (Principle XV): the screen's
owner declares the strip open, and contributions arrive through one typed mechanism.

For an operator, a contributed tab behaves like the screen's own tabs. It has an address, so a
link can open it. It is there only while its module is switched on and the operator may read what
it shows. Its count, if it has one, is read only when the tab is visible.

This page is written for two readers: the author of a module that adds a tab, and the owner of a
tabbed record screen that takes them. The binding contracts are in the repository under
`specs/197-universal-record-tabs/contracts/`, and the rules a host screen must follow are in
`specs/conventions/module-admin-surfaces.md` § *Record-tab hosts*. Where this page and either of
them seem to disagree, they are right.

## Two layers {#layers}

A contributed tab is first of all a content panel. Most panels show a module's own data and save
it, if at all, through the module's own API. Only some need to take part in the screen's Save. So
the mechanism has two layers:

| Layer | What the tab does | Where it is offered | What the tab declares or calls |
| --- | --- | --- | --- |
| **1, base** | shows a panel; each write it makes is immediate, through its own module's route and Command | every screen on this page | `recordTabComponent(...)` and nothing else |
| **2a, one Save** | its unsaved changes count in the screen's Save, its guard and its unsaved marker | the product editor, the organization and the customer | the panel calls `useSaveParticipant` |
| **2b, scopes** | tells the product editor at which scopes its panel works | the product editor | `tab.scopes` |
| **2b, host-entity fields** | holds slot fields of the host's declared form, saved in the host's request | the organization, the customer and the product editor | slot fields anchored `{ tab, position }` |

Opting into layer 2 is a property of **your contribution**, never of the screen. A tab that does
none of the layer-2 things is a layer-1 tab on any screen, including one that offers layer 2.

## Which screens take tabs {#hosts}

Each screen that takes contributed tabs is a **host**, and its strip is a **record-tab zone**: a
member of `RECORD_TAB_ZONE_NAMES` in `packages/contracts/src/admin-contributions.ts`. A zone is
named `<host>.<screen>.tabs`.

| Screen (module) | Zone | Props your panel receives | Where contributed tabs go | Default tab | 2a | 2b |
| --- | --- | --- | --- | --- | --- | --- |
| Product editor (`catalog`) | `product.editor.tabs` | `productId`, `productType`, `scope`, `saveSession` | after *SEO*, last | `details` | yes | scopes, fields |
| Order (`orders`) | `order.detail.tabs` | `orderId` | after *Comments*, last | `overview` | — | — |
| Organization (`organizations`) | `organization.detail.tabs` | `organizationId`, `saveSession` | after *History*, last | `overview` | yes | fields |
| Customer (`customers`) | `customer.detail.tabs` | `customerId`, `saveSession` | between *Profile* and *Activity* | `profile` | yes | fields |
| Opportunity (`crm`) | `opportunity.detail.tabs` | `opportunityId` | after *Events*, before *Notes* | `overview` | — | — |
| Quote request (`quote_requests`) | `quote_request.detail.tabs` | `quoteRequestId` | between *Modify* and *History* (after *Overview* on a closed request) | `overview` | — | — |
| Project (`projects`) | `project.detail.tabs` | `projectId` | before *History* | `overview` | — | — |
| Task (`tasks`) | `task.detail.tabs` | `taskId` | between *Attachments* and *History* | `comments` | — | — |

The props are each zone's entry in `AdminZonePropsMap` in the same file. They carry the record's
id and little else, on purpose: your panel reads what it shows through routes of its own module.
`productType` is a string so that a contribution can narrow on it with `match`; it is empty until
the editor has read the product.

Each host publishes a **host declaration** beside its zone, in `RECORD_TAB_HOSTS`. The product
editor's reads:

<!-- verbatim-from: packages/contracts/src/admin-contributions.ts -->

```ts
'product.editor.tabs': {
  hostModule: 'catalog',
  reservedIds: [
    'details',
    'attributes',
    'pricing',
    'variants',
    'composite',
    'media',
    'inventory',
    'links',
    'channels',
    'seo',
    'attachments',
    'scopes',
  ],
  defaultTab: 'details',
  saveSession: true,
  // The editor's scope switcher: Global, a channel, a channel and a language (feature 174).
  scopeLevels: ['global', 'channel', 'channel_language'],
  slotForms: ['product.edit'],
},
```

- `reservedIds` are the screen's own tab ids and every retired id it still redirects (here
  `attachments` and `scopes`). Your tab may not take one.
- `defaultTab` is where an address with an unknown or hidden tab lands.
- `saveSession: true` means the zone's props carry the screen's save session, so layer 2a is
  offered. Absent, it is not.
- `scopeLevels` means the screen edits at several scopes, so a tab may declare its scopes.
  Absent, it may not.
- `slotForms` lists the declared forms whose slot fields may be anchored to a contributed tab.
  Absent, none may.

The admin kit reads the reserved ids from the declaration, and so do the checks. A host that adds a
tab of its own adds its id to the declaration in the same merge request.

**Not every tab is a record-tab zone.** Five host tabs have a body that a module fills while the
host owns the button, its label and its place: `order.detail.payment`, `product.editor.channels`,
`product.editor.seo`, `organization.detail.sales` and `profile.security`. They are tab-body zones,
a different contract, and stay as they are. The price book, the product feed and the form builder
have tabs but take no contributed ones in this release.

## Adding a tab {#adding-a-tab}

### The declaration {#declaration}

A tab is one entry in your module's admin contributions (`src/admin/index.ts`, `zones`), declared
with `recordTabComponent` from `@endora-commerce/admin-kit/contributions`. The `tasks` module's
*Tasks* tab on an opportunity is the one in the tree today:

```ts
recordTabComponent('opportunity.detail.tabs', () => import('./zones/OpportunityTasksTab.js'), {
  tab: { id: 'tasks', labelKey: 'recordTab.label', countLabelKey: 'recordTab.countLabel' },
  count: () => import('./zones/opportunity-task-count.js'),
  weight: 100,
  requiredPermission: READ_PERMISSION,
}),
```

| Option | What it is |
| --- | --- |
| zone | a record-tab zone, as a string literal; any other zone is a type error |
| panel factory | a dynamic import whose default export is your panel; `tsc` checks it against the zone's props (`AdminZoneComponent<Z>`) |
| `tab.id` | the tab's address in `?tab=` (*Tab ids* below) |
| `tab.labelKey` | the tab's label, a key in **your** module's bundle |
| `tab.countLabelKey` | optional; the accessible name with the count, a template taking `{label}` and `{count}` that starts with `{label}`. Without it the kit's own `{label}, items: {count}` is used |
| `count` | optional; a dynamic import of a `RecordTabCounter<Z>`: called with the zone's props and an `AbortSignal`, it calls only your module's API and resolves to a non-negative integer. While it loads, after a failure, or without it, the tab has no count |
| `weight` | the order among contributed tabs; ties are broken by module id |
| `requiredPermission` | the permission code the operator needs to see the tab. It must cover **every** read the panel makes, so a tab that is drawn is never empty |
| `match` | optional; narrows the tab to mounts whose props carry these values, for example `{ productType: 'configurable' }` |
| `tab.scopes` | layer 2b only (*Layer 2b: scopes* below) |

Both label keys live in your module's `i18n/en.json` **and** `i18n/pl.json`; the registered-bundles
test fails when either language lacks one. The label is resolved in the admin's language from your
bundle, never the host's.

The panel itself is an ordinary component:

```tsx
export function OpportunityTasksTab({ opportunityId }: AdminZoneProps<'opportunity.detail.tabs'>): ReactNode {
  return <TasksPanel kind="opportunity" recordId={opportunityId} layout="tab" />;
}
```

The tab's label names the panel, so the panel repeats no heading. A record tab is part of a
detail screen, not a destination of its own, so it adds no command-palette action and no
permission code beyond the read code your module already has.

### Tab ids {#tab-ids}

A tab id is part of an address that operators save and share, so treat it as permanent: renaming
one breaks every saved link to it.

- **Write new ids as `<moduleId>.<localId>`**, for example `quote_notes.notes`: your module's
  registry key, a dot, and a short lowercase id (`^[a-z][a-z0-9-]{0,31}$`). The prefix tells a
  reader where the tab comes from.
- A plain id without the prefix is still accepted. `check:admin-zones` warns on it and fails
  nothing. The *Tasks* tab's `tasks` predates the convention and keeps its id, because saved links
  and notifications hold `?tab=tasks`; it is the one known warning.
- A dotted id with **another** module's prefix misstates the tab's origin and is refused.
- `.`, `_` and `-` are unreserved in URLs, so the id travels in `?tab=` unencoded. Do not use
  another separator.
- An id may not be one of the host's `reservedIds`, and two contributions to one zone may not share
  an id.

Whatever its id, a tab's origin is always visible: the kit puts `data-module="<moduleId>"` on the
tab's button and on its panel, and the check lists every contributed tab with its module.

## What the host guarantees {#host-guarantees}

### Placement {#placement}

Contributed tabs appear together, in one run, at the slot the host chose (the table under *Which
screens take tabs*): by default after the host's content tabs and before its audit-trail tab
(*History*, *Activity*), which stays last (on the customer page both do, *Activity* and then *History*). Within the run they are ordered by `weight`, then by
module id. A strip with many tabs scrolls; no host caps the number.

### Presence {#presence}

A contributed tab is not drawn when:

- your module is off on either axis, its platform availability or its operator activation
  ([Module lifecycle](../modules/lifecycle.md));
- the operator does not hold its `requiredPermission`;
- its `match` does not agree with the zone's props;
- its id is one of the host's reserved ids, or an earlier contribution took the id. In development
  the kit warns once, naming your module.

All of this is decided **before** anything loads. A tab the operator cannot see costs no download
of your chunk and no request to your routes, its count included. When activation is read again
and your module is now off, the tab leaves the strip.

### The address {#address}

Every host selects its tab from `?tab=<id>`:

- an id that is one of the host's tabs, or a contributed tab that is drawn, is selected on first
  paint, so a saved link opens your tab directly;
- any other id — unknown, or your tab while it is hidden — opens the host's default tab, with no
  error and the address left as it was;
- selecting a tab **replaces** the history entry rather than adding one, and keeps every other
  query parameter (the product editor's `?scope=` and the others) and the navigation state, such
  as the place a *Back* link returns to;
- a selected contributed tab that leaves the strip falls back to the default tab.

Whether selecting the default tab writes `?tab=` or leaves it out is each host's own choice;
either way, an address without `?tab=` opens the default tab.

### Errors {#errors}

Your panel renders inside the zone's error boundary. If it throws, only its body shows the error
state; the strip and the other tabs keep working.

## Writes in layer 1 {#layer-1-writes}

A layer-1 panel stages nothing. Each write it makes is **immediate**:

- through a route of your own module, gated by `requireAdmin('<your code>')`
  ([Permissions](./permissions.md));
- run through `CommandBus.run`, so it is audited like every other admin write
  ([Command Bus](./command-bus.md));
- with the kit's `ImmediateBadge` (`@endora-commerce/admin-kit/components`, "Applies
  immediately") on the heading of each section that writes.

The host's Save, its count of unsaved changes and its leave guard ignore a layer-1 tab, on every
host, including one that has a Save. A panel that holds edits in component state and expects the
host to save them loses them on the next tab switch; that is a defect of the panel, and layer 2a is
the fix.

## When to opt into layer 2 {#when-layer-2}

| Your tab… | Use |
| --- | --- |
| lists, shows or acts on your module's own records (documents, claims, shipments, notes), each action its own audited write | **layer 1** |
| edits values your module stores, which the operator expects to save with the rest of the record under one Save, on the product editor, the organization or the customer | **layer 2a** |
| behaves differently at a channel or a channel and language on the product editor, or makes sense only at Global | **layer 2b scopes**, with or without 2a |
| holds facts about the host record itself (a value per organization or per product that the host's audit entry should record and field rules should govern) | host-entity fields (*Host-entity fields on a contributed tab* below) |

If in doubt, start with layer 1. Opting in later changes your panel and your declaration, never
the host.

## Layer 2a: one Save {#one-save}

On the product editor, the organization and the customer, the zone's props carry `saveSession`.
A panel joins the screen's one Save by passing it to `useSaveParticipant` from
`@endora-commerce/admin-kit/lib`:

```tsx
const part = useSaveParticipant(saveSession, { key: 'claims', label, writable, loaded }, handlers);
```

- `key` is local to your module; `label` is translated from your bundle and names the part in the
  save summary.
- `writable` comes from your module's own write code. A contribution declares no write permission
  of its own; a part that is not writable never becomes dirty.
- `loaded` is what the panel read, or `null` while it reads. It seeds the draft while the part is
  clean.
- `handlers` are `changeCount`, `validate` and `save`. `save` is your module's existing write, so
  its Command and its audit are unchanged. The handlers must not depend on component state: they
  may run after the panel has unmounted.

Keep every unsaved value in the participant's draft (`part.draft`, `part.setDraft`), never in
component state alone. The panel unmounts when the operator opens another tab; the session keeps
the draft.

What the operator then gets, with no change to the host:

- switching tabs keeps the change, and your tab shows the unsaved marker, a dot with "unsaved
  changes" in its accessible name;
- the host's Save counts your change, checks every part first and writes nothing if one refuses,
  then writes the host's own changes first and your part after them;
- a refusal is listed in the save summary with **Show**, which selects your tab and focuses its
  first invalid field;
- if your write fails after the host's succeeded, the summary reports a partial save, your part
  stays staged, and the next Save writes only it;
- leaving the record, or switching the product editor's scope, asks *Save / Discard / Stay*
  through the host's one guard;
- after a version conflict, *Reload* discards every staged change, yours too, and remounts your
  open panel so that it reads again;
- if your module is switched off while your part holds changes, the session drops them with the
  kit's "switched off" notice.

Your panel renders no Save button, no "saved" message, no save-on-change and no unsaved-changes
prompt of its own. A tab that is never opened never registers a part, so it is never dirty and
never written. The general rules of a save participant are in
`specs/conventions/module-admin-surfaces.md` § *Zone-panel editors save once*; the host's side is
item 9 of § *Record-tab hosts*.

On the order, the quote request, the opportunity, the project and the task, the zone's props
carry no session, so a panel there that calls `useSaveParticipant` does not type-check. There,
every tab is a layer-1 tab.

## Layer 2b: scopes {#scopes}

The product editor edits a product at three scope levels: Global, a channel, and a channel and a
language. A contributed tab there can say which of them its panel supports:

```ts
recordTabComponent('product.editor.tabs', () => import('./zones/LogisticsTab.js'), {
  tab: { id: 'logistics.shipping', labelKey: 'productTab.label', scopes: ['global'] },
  weight: 100,
  requiredPermission: 'logistics:read',
});
```

- `scopes` is a subset of the host's `scopeLevels` and always includes `global`, because the
  notice shown elsewhere offers *Edit at Global*.
- At a level outside `scopes`, the tab stays in the strip and its body is the editor's own notice,
  "This tab is not available at `{scope}`.", with **Edit at Global** for an operator who may write.
  Your panel is not mounted there, so its chunk is not fetched.
- A tab **without** `scopes` renders at every level. It receives the current `scope` in its props
  and decides itself what it shows there.
- With layer 2a as well, your part belongs to the session of the scope it was opened at, and the
  editor's guard asks before a scope switch.

`scopes` is typed from the host's declaration: on any other zone it is a type error, and so is a
level the host does not declare. The schema refuses a list without `global` or with a repeated
level, and `check:admin-zones` refuses all of these in the tree. The host's side is item 10 of
`specs/conventions/module-admin-surfaces.md` § *Record-tab hosts*.

## Host-entity fields on a contributed tab {#host-entity-fields}

Some values are facts about the host record itself: an organization's credit-insurance number, a
product's customs code. They belong in the host's audit entry and under the host form's field rules,
not in a side record your panel saves on its own. For those, your tab holds **slot fields** of the
host's declared form ([Admin form extensions](./admin-form-extensions.md)), anchored to the tab
rather than to a field or a section of the form:

```ts
anchor: { tab: 'credit.insurance', position: 'start' }
```

`tab` is the id of a tab your own module contributes, and `position` is `start` or `end`. The host
must list the slot's form in its `RECORD_TAB_HOSTS` entry's `slotForms`:

| Host | `slotForms` |
| --- | --- |
| Organization | `organization.edit` |
| Customer | `customer_account.edit` |
| Product editor | `product.edit` |

The opportunity and the project have a declared form too, but they render it inside one tab of
their own, not around the strip, so a contributed panel would not find it. They list no form until
they do. The order, the quote request and the task have no declared form.

What the operator gets, with no change to the host:

- Your panel places the fields with `<ContributedTabFields />` from
  `@endora-commerce/admin-kit/components`, wherever it wants them among its own content. The host
  renders your panel inside its `DeclaredFormProvider`, which is how the component finds the form.
- The values ride in the host's own request, in `extensions.<moduleId>`, and are saved by the host's
  one Save. Your module's `fieldSlotHook` writes them inside the host's Command, so they appear in
  the host's audit entry and the host form's field rules hold them. They are not a save-session
  participant. They are submitted even while their tab is closed.
- A field is read-only when the served `slotPermissions` say so, and absent when the host's read
  did not serve your module's key. On the product editor they are read-only outside Global, as every
  product slot field is.
- A refusal (`422 FIELD_RULE_VIOLATION`, `FIELD_SLOT_INPUT_INVALID`, `403 FIELD_WRITE_FORBIDDEN`)
  selects your tab and focuses the field, whichever tab the operator saved from. The host reads
  the refused path with the kit's `refusedFieldPath` and maps it to a tab with `tabOfKey`.
- On the **Form layout** screen such a slot is listed under your tab's label. An operator may
  change its label and help or hide it, but not move it: its place is the tab.

`check:admin-forms` refuses an anchor on a tab your module does not contribute, or on a form the
tab's host does not list, as `unknown-anchor-tab`. How to declare the slot is
[On a tab your module contributes](./admin-form-extensions.md#slots-on-a-contributed-tab); the
host's side is item 11 of `specs/conventions/module-admin-surfaces.md` § *Record-tab hosts*.

## Making a screen a host {#adopting}

A tabbed record screen adopts in one merge request in its own module, changing no file of the kit
and naming no contributor: a zone member and its props, a `RECORD_TAB_HOSTS` entry written as
literals, one `useRecordTabZone('<zone>', props)` call with memoised props, one splice of
`contributed.tabs` into its `RecordTabs` items, `contributed.renderPanel(activeTab)` in its body,
`?tab=` handling, and a host test with a test-only contributor. The checklist, with every rule it
must keep, is `specs/conventions/module-admin-surfaces.md` § *Record-tab hosts*: items 1 to 8 for
layer 1, item 9 for a host with one Save, item 10 for a host with scopes. A tabbed record screen
added later adopts in the merge request that adds its strip, unless that merge request says why
not.

Two hosts to read before writing a third:

- the organization, with layer 2a: the `organizations` module's `OrganizationDetail.tsx` page,
  its tab constants and `organizationTabOf` in `organization-detail-tabs.ts`, and its host test
  `admin/test/modules/organizations/OrganizationDetail.record-tabs.test.tsx`;
- the product editor, with layers 2a and 2b: the `catalog` module's `ProductEditor.tsx` page, its
  tab constants in `product-editor-tabs.ts`, and its host test
  `admin/test/modules/catalog/ProductEditor.record-tabs.test.tsx`.

## The checks {#checks}

`pnpm --filter backend run check:admin-zones` reads every render site and every contribution,
against `RECORD_TAB_HOSTS` from the built contracts (run `pnpm run build:packages` first):

| Finding | Severity | Reports |
| --- | --- | --- |
| `record-tab-zone-wrong-renderer` | refusal | a record-tab zone named in `<AdminZone>` or `useAdminZone`; only `useRecordTabZone` renders one |
| `record-tab-id-reserved` | refusal | a contributed id that is one of the host's `reservedIds` |
| `record-tab-id-duplicate` | refusal | two contributions to one zone with one id |
| `computed-tab-id` | refusal | a `tab.id` that is not a string literal |
| `record-tab-id-foreign-prefix` | refusal | a dotted id whose prefix is another module's id |
| `record-tab-scopes-unscoped` | refusal | `scopes` on a zone whose host declares no `scopeLevels`, without `global`, with a level the host does not declare, or not written as an inline array of string literals |
| `record-tab-forward-unreadable` | refusal | a `recordTabForward` whose `from` is not a string literal |
| `record-tab-forward-wrong-zone` | refusal | a `recordTabForward` joining a zone that is not a record-tab zone, or a zone to itself |
| `whenSetting-undeclared` | refusal | a `whenSetting` (a nav entry, a palette action, a contribution) naming a setting no module declares as a boolean with `surfaceFlag: true`, or whose `code` is not a string literal |
| `record-tab-id-not-namespaced` | warning; exit status unaffected | a contributed id without the `<moduleId>.` prefix |

`pnpm --filter backend run check:admin-forms` adds `unknown-anchor-tab`, a refusal: a slot anchored
to a tab its module does not contribute, or to a form the tab's host does not list in `slotForms`.

Every run lists each contributed tab as zone, id and module:

```text
[admin-zones] record-tab opportunity.detail.tabs tasks (module=tasks) <file>:<line>
```

Beside it:

- `tsc` refuses a zone member without a host declaration and the reverse, a panel or a count loader
  that does not fit the zone's props, a `useSaveParticipant` on a zone without a session, and
  `scopes` on a host without scope levels;
- the registered-bundles test (`backend/test/unit/_i18n/registered-bundles-shape.test.ts`) refuses
  a `labelKey` or `countLabelKey` missing from your module's `en.json` or `pl.json`;
- `check:release-intent` holds the zone names, their props and each host's reserved and default
  ids to the contract surface (*What is on the contract surface* below).

## What is on the contract surface {#contract-surface}

A record-tab zone's name is **stable**: it is renamed only by shipping the new name beside the old
one, deprecated for a release. Its props are **additive-only**: a host may add a prop, never
remove or narrow one. A host's `reservedIds` and `defaultTab` are **stable**: an id your tab must
not claim does not appear between releases without notice. [The contract surface](./contract-surface.md)
says what each tier means for your module.

## Prior art {#prior-art}

Magento 2, Medusa.js v2 and Sylius 2 each let a module add to an admin record screen. The
comparison, made for this design and kept with its sources in
`specs/197-universal-record-tabs/research.md` § *Prior art*:

| | Magento 2 | Medusa.js v2 | Sylius 2 | Endora |
| --- | --- | --- | --- | --- |
| Unit of contribution | a fieldset, a form modifier or a legacy tab block | a widget in a fixed zone | two Twig hookables, one for the tab link and one for the pane | one declaration: label, count and panel together |
| A tab of its own | yes, in two incompatible systems | no; widgets stack | yes | yes |
| Joins the host's Save | automatically for EAV attributes, otherwise an observer or a plugin | never; a second Save | form extensions do | opt-in and typed (layer 2a) |
| Scope | the host handles EAV attributes only | none | the host's own models only | declared by the tab (layer 2b) |
| Permission per tab | checked by hand | checked by hand | none in core | declared `requiredPermission`, applied before anything loads |
| Order | `sortOrder` | operator layout | `priority` | `weight`, then module id, in a slot the host chose |

What we took: a typed slot with an arbitrary panel that saves itself (Medusa's widget), and label
and content declared together (rather than Sylius' two hooks that can drift apart). What we did not
take: joining the host's Save implicitly or after the fact (Magento's observers), and hiding a tab
by having its panel render nothing, which still costs its download and leaves an empty tab.

## See also {#see-also}

- [Admin form extensions](./admin-form-extensions.md) — fields of your module inside a core form.
- [The customisation ladder](./customisation-ladder.md) — where admin extensions sit among the
  ways to change core.
- [Permissions](./permissions.md) — permission codes and `requireAdmin`.
