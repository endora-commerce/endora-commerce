# Admin surfaces a module owns — permissions, the command palette, zone-panel saves, record-tab hosts, form extensions and breadcrumbs

**Open this before adding or changing an admin permission code, a route gated by
`requireAdmin(...)`, a command-palette action, an AppShell nav entry, a zone host or zone
panel that writes, a tabbed record screen or a tab contributed to one, a core admin form
that adopts a declared form, or a screen's own breadcrumb crumbs.** One of the bodies
`AGENTS.md` routes to; it is the single home for these rules, so never restate them in
`AGENTS.md` or in a tool-specific pointer file.

## Admin permissions

Every module with routes gated by `requireAdmin(...)` **must** register its permission codes
so they appear on `/admin-roles` and pass the CI inventory.

1. **`manifest.ts`** — `permissions: [{ code, label, module?, requires? }]` for every code this
   module owns. `requires` is **advisory** (D-175, feature 080 T057): the codes a role holding
   this one also needs before the surface it opens is whole. Nothing reads it at runtime, no
   upsert is refused, and it is **not** a lifecycle edge — it puts no module in your
   `dependencies` and does not stand in the way of an operator switching that owner off. The
   role editor renders the shortfall for the codes currently ticked, with a one-click add.
   `requires` is all-of; where any one of several codes will do, declare `requiresAnyOf`,
   groups of which a role needs one code each, advised through a group's first offered code
   (issue #3238: `rfqs:see_all` beside `rfqs:read` or `rfqs:handle`).
   **Do not write a fact the platform already derives.** *A module enforcing a code another
   module owns* is a different question, it is derived from the gates and the manifests
   (`backend/test/helpers/foreign-gates.ts`, D-173), and declaring it here as well would be two
   answers to one question waiting to disagree — the shape D-100 is about. `requires` carries
   what nothing here can work out: a coupling running from an admin screen's own fetches to
   another module's route, plus the judgement of whether a role without the second code is
   broken or merely degraded in a way somebody accepted. Measured before the field was added:
   of 705 `apiClient` call sites in module-owned admin layers, 82 name their path as a plain
   literal, and 299 of the 689 admin route registrations bind their `preHandler` to a variable —
   so even the derivable half would be a heuristic over a minority of the sites, and the
   judgement is not derivable at all.
2. **`manifest-index.generated.ts`** — **generated** (feature 072): a module that ships a
   lifecycle-shape `manifest.ts` is picked up by the tree walk. Run
   `pnpm --filter backend run composer:generate` and commit the result; never edit the file.
   It is the only generated manifest registry (feature 071, F2) — `registered-manifests.ts`
   derives `REGISTERED_MANIFESTS` from it, and the deployment-resolved set on top of that.
3. **Routes** — `requireAdmin('…')` literals must match manifest `code` values exactly.
   The inventory scanner reads the call in every shape the tree writes it (bare,
   through `deps.`/a cradle, optional-call, `requireAdminAny([…])`, a constant or a
   permission-map member, and a `hasPermission` capability check), and **fails on an
   argument it cannot resolve** rather than skipping it. Write the code as a literal or
   a resolvable constant; do not compute it. It reads `.tsx` component files too (issue
   #1105), and `OWNER[kind].prop` on a module-local map as every value of `prop`. A
   `hasPermission` / `hasAnyPermission` check in an admin layer decides whether a
   **control** is shown, so D-173's foreign-gate sweep reports a foreign code there as
   `admin-ui-control` and passes it; a foreign code gating a route is judged as before. The
   admin shell is scanned as a host root (`moduleId: null`, issue #1106), where
   `requiredPermission:` string and array literals in nav entries and tiles are read too —
   an array as one any-of site; an object carrying `element:` stays a route gate. A
   module's `admin/` directory is read the same way (issue #1123): its nav entries, zones
   and `isVisible({ … })` checks are controls, a route contribution (an object carrying
   `component:`) stays a route gate, and the value may be a constant, a permission-map
   member or a spread of a constant array (`[...READ_PERMISSION]`) — anything else is
   reported unresolved.
   **Declare the gate as the route's `preHandler`, and do not check the session inside the
   handler instead.** The platform moves the `preHandler` chain a route declares to that
   route's `preValidation` (`packages/platform/src/http/guards-before-validation.ts`), so a
   refused caller is answered `401`/`403` before the schema is consulted; a session check
   written in the handler runs after validation and answers `400` first. A guard therefore
   sees `request.body` parsed and **not validated** — the full statement is
   `docs/docs/architecture/permissions.md` § *When the gate runs*.
4. **i18n** — `adminRoles.permission.<code>` in **your own module's** `i18n/en.json` and
   `i18n/pl.json`, flat, in both shipped languages
   (`specs/091-module-owned-admin-surfaces/`, Phase 3). This item said `_i18n/i18n/{en,pl}.json`
   until 2026-08-30, and that instruction cannot be followed by a module installed from a
   registry: `_i18n`'s bundle is a file in this repository. The **89** labels still in it are
   the legacy block, a per-owner two-way ratchet in
   `backend/test/helpers/permission-labels.ts` — a label added there fails, and a number left
   standing after that owner's labels moved fails too. Never raise one to make the build pass;
   an owner retires by having its entry deleted, and when the last one goes the block goes with
   it. Whether the resolution reaches your bundle is not a matter of taste either: it did not
   until Phase 3, so `mfa`, `pwa`, `stripe` and `prompt_actions` each shipped their labels in
   their own bundle *and* in `_i18n`'s and only the second copy ever rendered — the screen
   looked the key up in the synthetic `core` namespace alone. It now resolves over the merged
   bundle (`admin/src/modules/admin_users/permission-label.ts`), so one home is enough and two
   is a duplicate.
5. **AppShell** — `requiredPermission` on nav entries where applicable.
6. **CI** — `pnpm --filter backend exec vitest run test/contract/admin_users/permission-inventory.test.ts`
   before opening the MR. It sweeps **both** directions — enforced ⇒ grantable and
   grantable ⇒ enforced — plus the label coverage, so a permission declared before its
   gate lands fails just as loudly as one gated before it is declared. The label half is the
   file's second `describe` and answers item 4's rule rather than a second question of its own:
   `missing-label` and `split-label` (a label in one shipped language and not the other),
   `foreign-label` (a module labelling a code its manifest does not declare),
   `orphan-legacy-label`, and the ratchet. It discloses what it read in the estate's grammar —
   `[permission-labels] read: files=… sites=… sources=manifest-index:…` — with the generated
   manifest index as the independent author, so a module tree that moved refuses instead of
   reporting clean over the modules it can still find (issues #244 and #215). It carries the
   ratchet rather than a new `check-*` script because it is already the instrument that answers
   "does this code have a label", and two derivations of one population are two answers waiting
   to disagree. The file's **third** `describe` is item 1's `requires`, on the same reasoning
   and with the same disclosure (`[permission-dependencies] read: …`): the machine owns exactly
   one half of that field — that a requirement names a code the platform's **vocabulary** holds,
   `listKnownCodes()` and deliberately not the grantable set, so a requirement on a
   switched-off module's code is not a finding — because a typo, or a code its owner renamed,
   would otherwise advise an operator forever to grant something that does not exist. The rule
   and its red proofs are `backend/test/helpers/permission-dependencies.ts` and
   `backend/test/unit/admin_roles/permission-dependencies.test.ts`.

Do not duplicate shared codes from core `PERMISSION_CATALOGUE`
(`packages/contracts/src/admin.ts`). Contract:
`specs/026-admin-roles-permissions/contracts/module-manifest-permissions.md`.

**A code has three notions attached to it and they are not one thing** — `module`, a display
grouping that need not be a module id at all; `owners`, the set whose presence keeps the code
grantable; and the **vocabulary versus grantable** split. Until D-175's T058 only the first was
visible anywhere, which is why a reader seeing `module: 'quote_requests'` on `rfqs:handle`
reasonably concluded there was one owner and D-173 is the proof that a careful reader got it
wrong. All three are written down **once**, in `docs/docs/architecture/permissions.md`; `owners`
is now on the wire on `GET /api/v1/admin/permissions` and rendered on `/admin-roles` wherever it
says something the grouping does not.

## Command palette (Principle XVI)

Every module with an admin surface **must** be discoverable under ⌘K / CTRL+K. Sidebar-only
is not enough.

1. **`manifest.ts`** — `actions: [{ id, labelKey, descriptionKey, icon, targetRoute,
   requiredPermission, keywords, keywordsKey, weight }]` for the module's landing surface plus its few
   highest-value operator actions. Curate — this is a discovery surface, not a route dump.
2. **`requiredPermission`** — the code gating the target surface, so the palette never
   advertises a 403. A screen that either of several codes opens alone takes a list, any one
   code of which offers the action (issue #3451) — one action, never one per code, which would
   show a role holding both the entry twice; every code in it must open the target on its
   own, and an empty list is refused. Where the screen's API is not the one its SPA path names (a tab served
   by another endpoint), add the optional **`entryApiRoute`** — the `/api/v1/admin/…` route
   the screen opens on — so `check:action-route-permissions` compares against it instead of a
   guess (issue #1088). Do not ledger a disagreement that a declaration would answer.
3. **i18n** — `labelKey` / `descriptionKey` are **relative to the module namespace**
   (`actions.openX.label`, not `<module>.actions.openX.label`) and live in the module's own
   `i18n/en.json` + `pl.json`. Those files must be a **flat** `{"a.b.c": "text"}` map — a
   nested object fails `TranslationBundleEntriesSchema`, the boot reconciler only logs and
   skips it, and the palette silently renders raw keys. `keywords` are **English** and match
   in every language; a search word in another language goes in the bundle under the
   action's `keywordsKey` (same relative form, value a comma-separated list, an entry in
   **both** `en.json` and `pl.json`), never inline in the manifest (issue #560). A manifest
   keyword word that no registered `en.json` uses fails
   `backend/test/unit/_i18n/registered-bundles-shape.test.ts` (issue #573): move it to the
   bundle, or — if it is English or a technical token — add it to that test's allowlist.
4. **`icon`** — must be in `KnownIconNameSchema` (`packages/contracts/src/admin-actions.ts`);
   adding a name there requires the matching entry in
   `admin/src/lib/admin-actions/icon-map.ts` in the same MR.
5. **`targetRoute`** — a real admin route (no query string; the route regex rejects one).
   Deep-link actions need an actual route, e.g. `/credentials/new`.
6. **CI** — `pnpm --filter backend exec vitest run test/unit/_i18n/registered-bundles-shape.test.ts`
   verifies that every registered module's on-disk bundles load and that every manifest action
   key resolves in every shipped language. `pnpm --filter backend run check:action-route-permissions`
   verifies item 2 itself: that the declared code is the one enforced on **this action's**
   `targetRoute` and not merely a code enforced somewhere. The permission inventory's two
   directions cannot see that — both codes in issue #232 were real, declared and enforced —
   so a valid code on the wrong route was invisible until this check existed.
7. **Coverage** — `pnpm --filter admin exec vitest run test/unit/palette-coverage.test.ts`
   holds every admin destination a module contributes to the palette (issue #510, which found
   `taxes`, `blog`, `carts` and `mfa` short of it). A *destination* is a static path the module
   declares as a route (`src/admin/index.ts` `routes`) or as a sidebar entry's `to`; a path with
   a `:param` or `*` segment is a detail screen, which no action can target, and is never one.
   It is *covered* when some manifest action — any module's — names it as its `targetRoute`.
   Three classes, three treatments:
   - the **landing** route (`index: true`) must be covered, with no exception;
   - a **sidebar** destination must be covered, with no exception — a sidebar entry is
     top-level by definition. The gaps that predated the rule were held in a shrink-only debt
     ledger until issue #516 paid the last of them and removed it with its code path;
   - **any other** static route — a create form its list opens, a tab of another screen, a
     legacy address kept for bookmarks — is covered **or** listed in the test's
     `PALETTE_EXEMPTIONS` under its module, with a reason. That ledger is the escape hatch, and
     it is two-way: an entry whose route gained an action or stopped being contributed fails
     as stale.

   And one rule per **module** rather than per destination (issue #82): a module contributing
   an admin page — any route, parameterised or not, or a sidebar entry — declares at least one
   action **of its own**, with no exception (`module-without-action`). Coverage alone cannot see
   a module whose screens only another module's actions advertise, or whose pages are all detail
   screens. A module contributing only zones (`payments`' order-detail tab) has no page and is
   not asked. It landed with every module compliant, so it has no ledger, on the sidebar rule's
   precedent.

   Curating (item 1) therefore means choosing which non-sidebar routes to exempt, in writing,
   rather than leaving a screen out silently. Which code the covering action carries stays
   item 2's question and `check:action-route-permissions`'; this test does not ask it again.
   Its population is `admin/src/modules.generated.ts`, reconciled against the manifests of the
   admin's module dependencies, and it prints what it read (`[palette-coverage] read: …`).
   It is judged once for bare core and once **per deployment on disk**: core's registry and
   manifests plus that deployment's `admin/src/deployments/<deployment>.generated.ts` and the
   manifests of its overlay modules (`specs/190-overlay-full-modules/` FR-085). The analysis is
   `@endora-commerce/cli/lib/palette-coverage.js`, which `endora generate` also runs over an
   instance's overlay modules, exiting 1 after writing; the exemption ledger is this
   repository's, and an instance has none.


## Zone-panel editors save once (FR-083)

**An admin editor that mounts a zone panel which writes has exactly one Save.** Provenance:
`specs/180-one-save-zone-editors/` (issue #407, owner rulings OQ-1…OQ-11), FR-083; the API is
`specs/180-one-save-zone-editors/contracts/save-participation.md`. The product, category,
organization, customer and sales-channel editors follow it; a zone host added later that mounts
such a panel **must** too. A host whose panels write nothing (they read the host's draft, or are
read-only lists) needs no session, and a zone of such a host carries no handle.

1. **The host offers a session.** Wrap the editor in `SaveSessionProvider` (from
   `@endora-commerce/admin-kit/lib`) with `resetKey` = the record (and, in the product editor, the
   scope) being edited, and `hostModule` = the host's module id. Every zone the editor mounts
   receives the session's handle as the `saveSession` prop, declared in that zone's props in
   `packages/contracts/src/admin-contributions.ts` as `readonly saveSession:
   EditorSaveSessionHandle`. A `useAdminZone` probe that passes placeholder props passes
   `INERT_SAVE_SESSION`. A zone with no handle in its props is a zone a contribution cannot join —
   the type-check refuses it.
2. **The host's Save runs the session.** The host's own unsaved changes are one `SavePart`
   (blocking, labelled in the host's catalogue); Save calls `session.run(hostPart)`, which checks
   every part first and writes nothing if any refuses, then writes the host part, then each
   participant in zone order through its own module's API. A refused or failed host write writes
   no participant; a participant that fails stays staged and the next Save writes only it. The
   count is the host's changes plus `session.dirtyCount`. A host with no Save of its own uses the
   kit's `SaveSessionActions`; every host shows `SaveSessionSummary` for a refusal or a partial
   save — except a confirm dialog that is itself the session, such as the one that deletes a
   customer, which words the refusal and the partial result as its own message. Such a dialog
   waits for `AdminZone`'s `onSettled` before it acts, so no question is skipped while it loads. Save is shown when the operator may write the host record **or** any participant.
3. **A panel joins through `useSaveParticipant`.** The contribution passes its `saveSession` prop,
   a module-local `key`, a translated `label` (its own module's catalogue), `writable` (its own
   write permission — a non-writable part never becomes dirty) and `loaded`, with `changeCount`,
   `validate` (its own checks plus any server pre-check its module offers) and `save` (its module's
   existing write, so its Command and audit are unchanged). It renders no Save button, no "saved"
   message, no save-on-change or on-blur and no unsaved-changes prompt of its own. A host-owned
   section joins through the same hook under `hostModule`, or is folded into the host part.
   `CustomFieldValuesPanel` takes the `saveSession` prop or the host-held `onChange` mode inside an
   adopting host and keeps its own Save only where the host does not adopt.
4. **Immediate actions stay immediate and say so.** A list action that is its own audited write
   (membership, links, warehouse stock and routing, members, moderation and the like) is not
   staged; the section carrying it shows admin-kit's `ImmediateBadge`
   (`@endora-commerce/admin-kit/components`, string `saveSession.immediateBadge` in `core`) on its
   heading while the action is offered. Do not add a module-local copy of the badge.
5. **One leave guard per page.** The page's one `useUnsavedChangesPrompt` is given the host's
   changes plus `session.dirtyCount`, and the host's own context switch (another record, another scope) asks *Save /
   Discard / Stay* through the same session. Tab switches ask nothing. Cancel discards without a
   dialog.
6. **Presence.** A participant of a module that is off never renders, so it never registers; the
   session drops a switched-off participant's changes with a notice and reports a
   `503 MODULE_DISABLED` as that part "switched off" (`module-activation.md`).
7. **Tests.** An adopting host's test registers a test-only participant from a module of its own
   and proves it joins the count, the order and the partial-failure retry with no host change
   (spec 180 SC-006).

## Record-tab hosts — a tabbed record screen takes contributed tabs

**A tabbed record screen lets other modules add whole tabs to its strip through a record-tab
zone, and a module adds a tab to another module's record screen only that way.** Provenance:
`specs/197-universal-record-tabs/` (issue #2240, owner rulings OQ-1…OQ-7, FR-001 – FR-028), which
generalises `specs/183-record-tab-contributions/`; the contract is
`specs/197-universal-record-tabs/contracts/record-tab-hosts.md` (RT7 – RT15). A *record screen*
shows one stored record reached by its id; a section strip between pages, a language switch or a
list filter is not one. A tab-body zone (the host owns the button, a module fills the body:
`order.detail.payment`, `product.editor.channels`, `product.editor.seo`,
`organization.detail.sales`, `profile.security`) is a different contract and stays as it is.

1. **Adopt in one merge request, changing no kit file and naming no contributor** (RT10):
   - one member in `AdminZoneNameSchema` and in `RECORD_TAB_ZONE_NAMES`
     (`packages/contracts/src/admin-contributions.ts`), with its doc comment, named
     `<host>.<screen>.tabs` from the host's own word for the screen — `.detail.tabs` for a detail
     screen, `product.editor.tabs` for the product editor; one member per host screen (RT8);
   - one entry in `AdminZonePropsMap`, reusing a props interface where one fits; the props carry
     the record's id and, as strings, any value a contribution narrows on with `match`;
   - one entry in `RECORD_TAB_HOSTS`: `hostModule`, `reservedIds` (every tab id of the host's own
     and every retired alias it still redirects) and `defaultTab`, a member of `reservedIds`
     (RT7). A member without a declaration, or a declaration without a member, does not
     type-check. Write `reservedIds` as an inline array of string literals and `defaultTab` as a
     string literal — never a spread, a constant or a computed value, not even the screen's own
     tab list: `check:release-intent` derives a contract-surface row from each literal
     (`specs/conventions/contract-surface.md`, *The admin zone rows, read*) and refuses, exit 2,
     a row it cannot read. Item 5's host test is what keeps the literals equal to the screen's
     constants;
   - one `useRecordTabZone('<member>', props)` call in the host screen, with memoised props. The
     kit reads the reserved ids from the declaration; the `reservedIds` option only adds ids
     beyond it (RT9);
   - one splice of `contributed.tabs` into the host's `RecordTabs` items, spreading each item's
     `module` into the `TabItem` so the button carries `data-module`, and
     `contributed.renderPanel(activeTab)` in the body when the active tab is not one of the host's.
     A create form takes no contributed tab.
2. **Placement** (RT11, OQ-3 = A). The host splices the contributed run once; contributions
   order themselves by weight, then module id. The default slot is after the host's content tabs
   and before its audit-trail tab (*History*, *Activity*), which stays last; a host without one
   puts them last. Each adopted host's slot is RT11's table; the Opportunity's predates the
   default and stays after Events, before Notes (183 FR-010).
3. **The address** (RT12). The host selects a tab from `?tab=<id>` — one of its own or one in
   `contributed.tabs` — and any other id opens `defaultTab` with no error and the address left
   alone. Selecting a tab replaces the history entry (never pushes) and keeps every other query
   parameter and the navigation state. A selected contributed tab that leaves `contributed.tabs`
   falls back to `defaultTab` on the next render. Whether the default tab is the bare address is
   the host's existing choice.
4. **Tab ids** (RT7a, OQ-6 = C). A new contributed tab id follows `<moduleId>.<localId>`:
   `<moduleId>` is the contributing module's registry key and `<localId>` a plain id
   (`^[a-z][a-z0-9-]{0,31}$`), for example `quote_requests.notes`. The schema also accepts a plain
   id, and every id that predates the convention keeps its id — `tasks`' `tasks` on
   `opportunity.detail.tabs` is not renamed, because saved links and bell entries hold it. A
   dotted id with **another** module's prefix misstates the tab's origin and is not written.
   Host-owned ids stay plain. `.`, `_` and `-` are RFC 3986 unreserved, so the id travels in
   `?tab=` unencoded; do not introduce another separator. The origin of any tab, whatever its id,
   is the item's `module` and the `data-module` attribute the kit puts on its button and panel.
   `check:admin-zones` holds this (RT15; its findings are its row in `check-inventory.md`): it
   warns on a missing prefix, refuses another module's prefix, and lists every contributed tab as
   zone, id and module.
5. **Keep `reservedIds` true** (FR-024). A host that adds a tab of its own, or retires one into an
   alias it still redirects, adds the id to its declaration in the same merge request. A host test
   asserts that the screen's own tab constants (its tab list and its retired aliases) equal
   `reservedIds` and that its default tab equals `defaultTab` — the Opportunity's is
   `packages/modules/crm/src/admin/pages/opportunity-detail/tabs.host-declaration.test.ts`.
6. **A new strip adopts** (FR-023). A tabbed record screen added later adopts in the merge
   request that adds its strip, unless that merge request says why not.
7. **A contributed tab's writes are its own** (RT13). A tab that does not join the host's save
   session stages nothing: each write is immediate, through a route of its own module gated by its
   own `requireAdmin` code and run through `CommandBus.run`, and its section shows `ImmediateBadge`
   (item 4 of § *Zone-panel editors save once*). The contribution's `requiredPermission` covers
   every read its panel needs, so a drawn tab is never empty.
8. **The host test** (RT14, FR-027). Each adopting host ships a test with a test-only contributor
   from a module of its own test tree, proving: the tab is drawn at the host's slot and ordered by
   weight beside a second test-only tab; it is absent, with no chunk and no count request, when its
   module is off on either axis and when the permission is missing; `?tab=<id>` selects it on first
   paint and, while it is hidden, opens the default tab with the address unchanged; a reserved id
   and a duplicate id are not drawn; and its button and panel carry `data-module`.
9. **A host with one Save offers it to its tabs** (layer 2a,
   `specs/197-universal-record-tabs/contracts/record-tab-participation.md` P1, P2, P2.1; FR-030 –
   FR-036). The product editor, the organization detail and the customer detail do. Such a host:
   - declares `saveSession: true` in its `RECORD_TAB_HOSTS` entry, as a literal, and its zone props
     carry `saveSession: EditorSaveSessionHandle`. A contracts type test keeps the two equal;
   - passes `useSaveSession().handle` in the memoised zone props;
   - has **Show** consult `useSaveSession().tabOf(partId)` first. When it is not `null`, Show
     selects that tab and then focuses the first `[aria-invalid="true"]` in the panel. Only then
     does Show fall back to the host's own mapping;
   - spreads each contributed item's `unsaved` into its `TabItem`. A host tab's own marker counts
     only the parts whose `tabOf` is `null`;
   - passes the key it bumps on discard-and-reload as the hook's `panelKey`, so the open panel
     remounts and reads again. A host with no discard-and-reload, such as the customer detail,
     has no key to pass;
   - extends its item 8 test with a test-only participant. That test proves the count, the write
     order (host part first), Show, the marker appearing and clearing, the partial-failure retry
     and, where the host reloads, the remount.

   A contributed panel joins the Save only by calling `useSaveParticipant`. One that does not is
   still under item 7.
10. **A host that edits at several scopes lets its tabs declare theirs** (layer 2b,
    `specs/197-universal-record-tabs/contracts/record-tab-participation.md` P1, P3; FR-040,
    FR-041). Only the product editor does. Such a host:
    - declares `scopeLevels` in its `RECORD_TAB_HOSTS` entry, as a literal array that includes
      `'global'`;
    - passes its current level as the hook's `scopeLevel` option;
    - renders, for the active contributed tab whose `availableAtScope` is `false`, its own
      global-only notice alone, with *Edit at Global* for an operator who may write
      (OQ-4 = A). `renderPanel` returns `null` for that tab, so the panel is neither mounted nor
      fetched;
    - extends its item 8 test: a tab with `scopes: ['global']` at a channel shows the notice
      alone, and a tab without `scopes` renders at every scope with the scope in its props.

    A contribution declares `tab.scopes` only on such a host, as a subset of its `scopeLevels`
    that includes `'global'`. Without `scopes` the tab renders at every scope and decides what it
    shows there. `recordTabComponent` types `tab.scopes` from the host's levels, the schema refuses
    a level outside them, and `check:admin-zones` refuses all three shapes as
    `record-tab-scopes-unscoped`.
11. **A host with a declared edit form offers its slot fields to its tabs** (layer 2b,
    `specs/197-universal-record-tabs/contracts/record-tab-participation.md` P4; FR-050 – FR-053).
    The organization detail, the customer detail and the product editor do. Such a host:
    - lists the form in its `RECORD_TAB_HOSTS` entry's `slotForms`, as a literal array, and only a
      form it renders around its contributed panels. It also runs item 9's one Save, which carries
      the slot values in the host's own request;
    - calls `renderPanel` inside that form's `DeclaredFormProvider`, so a panel's
      `ContributedTabFields` finds the form. The kit submits a tab's slots even while their tab is
      closed;
    - routes a refusal to its tab. On a refused host request it reads
      `declared.tabOfKey(refusedFieldPath(err) ?? '')`, selects that tab when it is not `null`,
      and focuses the first `[aria-invalid="true"]` once the panel has mounted. Show on the host
      part does the same with the first key in `declared.errors`;
    - extends its item 8 test: a test-only slot anchored `{ tab, position }` on a test-only tab
      renders there with its stored value and writes in the host's request, and a field-rule
      refusal saved from another tab selects the tab and focuses the field.

    A contributor narrows the slot's `forms` to the forms the host lists. `check:admin-forms`
    refuses any other target as `unknown-anchor-tab`.

## Form extensions — adopting a declared form

**A core admin form that other modules may extend declares its fields, registers every writer of
them, and renders through the admin kit.** Provenance: `specs/193-admin-form-extensions/`
(FR-001 – FR-016, FR-041, FR-080 – FR-083, FR-113; constitution XV, *Core forms*); the contracts
are `contracts/form-field-declaration.md`, `field-rules.md` and `field-slots.md` there. The
published guide is `docs/docs/architecture/admin-form-extensions.md`. A form is adopted in full or
not at all: a host that renders a declared form owes every item below in the merge request that
first renders it, and a field set that invites a server-enforced kind owes items 3 and 4 before
any field accepts one.

1. **Declare in contracts.** The field set and its forms go in
   `packages/contracts/src/<host>-form.ts` with `defineFieldSet` and `defineAdminForm`, beside the
   host's body schemas. The field set's id is the record its owner writes (the `objectType` of its
   Commands), a form id is `<fieldSetId>.<form>`, and field keys are the write contract's names.
   `required` means the create must carry a value: a nullable key, an array with no minimum, a key
   the create defaults and a family member are not required. `accepts` starts as small as the
   host can honour and widens later (it is `stable`, `write`, in `contract-surface.md`); list in
   `systemValues` every fixed value a system path of yours writes. Each id and key is contract
   surface from the release that ships it.
2. **Declare in the manifests.** The owner lists the set in `fieldSets`. The module whose screen
   renders a form lists it in `adminForms`, in the merge request that first renders it, and depends
   on the field set's owner — `check:admin-forms` refuses a rendered form no manifest lists
   (`undeclared-form`) and a listed form nothing renders (`unrendered-form`).
3. **Register every writer.** `ctx.fieldSets([{ set, writers }])` from the owner's backend lists
   every Command the bus runs that writes a field of the set, with a pure `project` from its hook
   data to `{ before, after }` or `{ after, changed }` and the keys it `writes`: a hookable action
   offering `beforeCommit`, or, for any other Command, a `ruleCheckOnly` writer that supplies
   `hookData`. A per-record write that a stored-revert undo reverses never runs under a hookable
   action (176 §6); register it rule-check-only. A create's `changed` names only what the actor
   chose, so a derived or fixed value never meets `writePermission`. A writer of scoped values is
   `scoped` and projects one entry per scope it saves. A field that accepts `validation`,
   `requiredWhen` or `writePermission` must be projected by every writer that lists it
   (`accepts-unenforceable` refuses a field **no** writer lists).
4. **Hold completeness with a derived writer test.** In the owner's package, beside the
   registration, a test collects every action the owner's sources hand the bus — object literals
   with `action`, the first argument of its audited-write helpers, parameter-borne actions through
   their call sites, both branches of a ternary — and every published port method whose first
   parameter is an `EntityManager`, fails on one it cannot resolve, and classifies each as a
   registered writer, ledgered with a reason, or no write of the set, with a reason; staleness is
   checked against the full set, and zero collected fails (D-300.49). The five shipped instances are
   the precedent (`*-writer-completeness.test.ts`, `product-writers.test.ts`,
   `customer-account-field-set.writers.test.ts`). Beside it, `expectFieldSetMatchesSchemas` and
   `expectFieldSetWriters` from `@endora-commerce/test-kit/forms`.
5. **Carry `extensions` on every admin route that runs a writer.** Its body accepts an optional
   `extensions` object (at most 8 module keys) and forwards it to the Command, which answers a key
   no present hook module claims with `422 COMMAND_EXTENSION_UNCLAIMED`. A published port that
   reaches the Command forwards `options.extensions` the same way. The admin detail read **and**
   the write's answer serve `?extensions=<moduleId>[,…]`. A body that keeps custom-field values flat
   beside its own keys reserves the key `extensions` for that entity first (D-300.56).
6. **Render through the kit.** `useDeclaredForm({ form, … })`, `<DeclaredFormProvider form declared>`
   and a `DeclaredFormSection` per section, wrapping the host's own renderers rather than replacing
   them; the host's existing tests pass unedited, or the merge request names each one that asserted
   the old behaviour. Slot values ride in the host's one request and are not save-session
   participants (§ *Zone-panel editors save once*, item 3). A host whose facts each save on their
   own uses `slotSave: { mode: 'inline', save }` instead, and its write takes the row lock and
   advances its concurrency token on every write, an `extensions`-only one included, and re-reads
   with `?extensions=` after a `409`.
7. **Say who is a buyer.** A storefront Command that writes the set as the buyer's own is listed in
   its module's manifest `buyerSelfServiceActions` and carries, as `buyerSelfService`, the grant the
   module received from `ctx.buyerSelfServiceGrant(action)` (`specs/189-command-middleware/`
   D-296.14) — never `true`, which the bus refuses. A caller that passes the boolean option on an
   owner's port does so only for a buyer; `buyer-self-service-inventory.test.ts` lists every source
   that sets or forwards it.
8. **Before the merge request.** `check:admin-forms`, `check:divergence`, `composer:generate` and
   `manifests:generate` with no diff, the permission inventory for any owner-declared
   `writePermission` code, and the owner's module page saying which fields accept what. For the
   product editor, `scripts/check-paid-admin-layers.sh` as `check-inventory.md` describes it.

## Breadcrumbs — a screen names its record

**The shell derives a screen's breadcrumb trail from the route, and a screen that shows one record
appends that record's name with `useBreadcrumbTrail` (`@endora-commerce/admin-kit/components`).**
Provenance: issue #2629. The derived trail comes from the host crumb table in `AppShell.tsx`, then
from the longest nav entry whose `to` prefixes the path (`registryCrumbs`), then from the URL
segments. None of those knows a record's name, and the last one shows its id.

1. **Call it on every render, before any early return**, with the label empty until the record
   has loaded: `useBreadcrumbTrail([{ label: record?.name ?? '' }])`. The shell renders an empty
   label as "…", never as the id. The label is already translated: a crumb is a literal, not a key.
2. **A screen nested under a record** links the record and names itself as the leaf:
   `` [{ label: record?.name ?? '', href: `/organizations/${id}` }, { label: t('…') }] ``. The last
   crumb is the current screen and renders unlinked whatever its `href`.
3. **Put the route under its parent's path** (`/organizations/:id/relations`, not
   `/relations/:id`). The derived part of the trail then comes from the parent's nav entry. A path
   no route derives a trail for gets the screen's crumbs alone, in place of the URL segments.
4. **Nothing to clean up.** The crumbs go when the screen unmounts, and the shell ignores a trail
   set on another path, so a screen that stays mounted from one record to the next never shows
   the previous name. Outside the shell (a screen rendered alone in a test) the hook does nothing.
5. **A screen no sidebar row covers names itself**, with its own title:
   `useBreadcrumbTrail([{ label: t('…page.title') }])`. Without it the operator reads the words of
   the address, in every language (issue #3882). A parent crumb is the screen the operator comes
   from, by its menu title; where there is none, leave it out. The routes are held to this by
   `admin/test/components/AppShell.breadcrumb-coverage.test.ts`.
6. **"Page not found" has its own trail.** A route whose module is off, or whose permission the
   administrator lacks, still has the nav entry a trail is derived from. The shell's not-found page
   reports its path and the shell shows one crumb in place of the derived trail
   (`admin/test/components/App.not-found-breadcrumb.test.tsx`); a module does nothing for it.
7. **Tests.** The shell's rendering is held by
   `admin/test/components/AppShell.breadcrumb-trail.test.tsx`. A screen's own test provides
   `BreadcrumbTrailContext` with a recording setter and asserts the crumbs it sets, as
   `admin/test/modules/organizations/organization-detail-breadcrumb.test.tsx` does.

## The generated admin registry conflicts, and is regenerated rather than merged

`admin/src/modules.generated.ts` is a tracked artefact `composer:generate` writes, with one import
and one entry for every module package that ships an `./admin` layer; its sibling
`admin/src/tailwind.generated.css`, written by the same command, gains a line per module the same
way. Two branches that each add
or remove an admin surface therefore **always** conflict in it, at the same few lines, and that
conflict is expected, not a sign that either branch is wrong (issue #92). **Never resolve it by
picking a side or by merging the hunks by hand**: the registry is the admin's only list of module
screens, and an entry lost in a hand merge drops that module's routes, sidebar entries and zones
without an error anywhere. Merge the base branch, discard both sides of the generated file (and of
its CSS sibling if it conflicted too), run `pnpm --filter backend run composer:generate` on the
merged tree, and commit what it writes as the resolution.
`pnpm --filter backend run composer:check` then confirms that every committed artefact matches
the tree.
