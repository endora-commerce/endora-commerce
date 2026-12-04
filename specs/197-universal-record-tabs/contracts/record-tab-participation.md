# Contract: record-tab participation (layer 2, opt-in)

Normative once the owner rules OQ-1. Under OQ-1 A nothing here ships in 0.115.0; under B only
P1 (`saveSession` only), P2 and P3 ship; under C all of it. Every rule of
`specs/conventions/module-admin-surfaces.md` § *Zone-panel editors save once* and § *Form
extensions* applies unchanged; this contract adds only what a tab needs.

Opting in is a property of the **contribution**, never of the zone: a panel that calls
`useSaveParticipant` is in 2a; a contribution that declares `scopes`, or whose module anchors slot
fields to its tab, is in 2b. A contribution doing none of these is a layer-1 tab on any host.

## P1 — Host declaration fields

```ts
export interface RecordTabHostDeclaration {
  // …layer 1 (record-tab-hosts.md RT7)
  /** 2a: the zone props carry `saveSession`. */
  readonly saveSession?: boolean;
  /** 2b: the editor scope levels the host edits at; absent = not scoped. Includes 'global'. */
  readonly scopeLevels?: readonly ScopeRef['level'][];
  /** 2b: declared form ids whose slot fields may anchor to a contributed tab here. */
  readonly slotForms?: readonly string[];
}
```

A type test in contracts holds `saveSession === true` exactly when
`AdminZoneProps<Z>` has a `saveSession: EditorSaveSessionHandle` member.

## P2 — 2a: joining the one Save

- On a host with `saveSession: true`, the panel receives `saveSession` and MAY call
  `useSaveParticipant(saveSession, { key, label, writable, loaded }, handlers)` (180 §2). It
  renders no Save, no saved message, no save-on-change and no prompt of its own.
- `renderPanel(id)` puts `tabId: id` in `ZoneContributionContext`; the store records it as the
  participant's `tab`. `useSaveSession().tabOf(partId)` returns it, or `null` for a host-owned or
  stack-zone part.
- The host's **Show** handler selects `tabOf(partId)` when it is not `null`, before its own
  zone-to-tab mapping (the product editor's `tabOfZone`), then focuses the first
  `[aria-invalid="true"]` in the panel.
- `contributed.tabs[i].unsaved` is the kit's `core` string `recordTabs.unsaved` (EN "unsaved
  changes", PL "niezapisane zmiany") while a counted participant has that `tab`; the host spreads it
  into `TabItem.unsaved`.
- The hook option `panelKey` keys the panel's error boundary. The host passes the key it bumps on
  discard-and-reload, so the selected contributed panel remounts and re-reads.
- The panel keeps every unsaved value in its participant's draft (180 R2); it unmounts on a tab
  switch.
- `writable` comes from the panel's own module's write code. A contribution declares no write
  permission.
- Off while dirty: the session drops the part with its "switched off" notice (180 item 6).

### P2.1 — Host test additions (2a)

The RT14 test's contributor registers a participant and the test proves: the Save count includes
it; the host part is written first and the participant second; a refusal's **Show** selects the
contributed tab; the unsaved marker appears and clears; a failed participant stays staged and the
next Save writes only it (180 SC-006); reload remounts the panel.

## P3 — 2b: scopes

- A contribution to a zone whose host declares `scopeLevels` MAY declare `tab.scopes`, a subset of
  them that includes `global`.
- The host passes `scopeLevel: state.scope.level` to `useRecordTabZone`; each tab reports
  `availableAtScope`. A tab with no `scopes` is available at every level (layer 1) and receives the
  scope in its props.
- For a tab not available at the current level, the host renders its own global-only notice alone
  and does not mount the panel (OQ-4 = A, recommended).
- `check:admin-zones` reports `record-tab-scopes-unscoped` for `scopes` on a zone with no
  `scopeLevels`, for `scopes` without `global`, and for a level the host does not declare.

## P4 — 2b: slot fields in a contributed tab

- `AdminFieldContributionSchema.anchor` accepts `{ tab: '<tabId>', position: 'start' | 'end' }`.
- The kit exports `ContributedTabFields` from `@endora-commerce/admin-kit/components` (beside `DeclaredFormSection`, `packages/admin-kit/src/components/declared-form/`):

  ```tsx
  export function ContributedTabFields(props: { className?: string }): ReactNode;
  ```

  Rendered inside a contributed panel, it reads the host's `DeclaredFormProvider` and the
  contribution context, and renders the module's slots anchored to the current tab in layout order,
  through `FormField`, or through `InlineEdit` when the host's form uses `slotSave: inline`
  (193 §3.1). Outside a provider it renders nothing and warns once in development.
- A host listing forms in `slotForms` renders `contributed.renderPanel(id)` inside its
  `DeclaredFormProvider` for that form.
- Every 193 rule holds unchanged: rendered in edit mode only when the host read serves the module's
  key; read-only from served `slotPermissions`; values in `extensions.<moduleId>` of the host's
  request, written by the module's `fieldSlotHook` in the host's Command; field rules enforced
  there; not a save-session participant; product slot values at Global only, so on the product
  editor `ContributedTabFields` renders them read-only outside Global.
- `useDeclaredForm(...)` returns `tabOfKey(wireKey)`. A host's handler for `FIELD_RULE_VIOLATION`,
  `FIELD_SLOT_INPUT_INVALID` and `FIELD_WRITE_FORBIDDEN` selects `tabOfKey` of the first entry's
  path before focusing it.
- The 193 form-layout screen lists tab-anchored slots under the tab's label.
- `check:admin-forms` reports `unknown-anchor-tab` for a `{ tab }` anchor whose tab the module does
  not contribute, with a literal id, to a record-tab zone whose host lists the slot's form.
