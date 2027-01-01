# Contract: admin and storefront UI

UX rules: `.claude/skills/ux-laws/SKILL.md`. The designer owns final copy and layout. This file
fixes structure, files and behaviour only.

## 1. New files (keep page edits to wiring)

```text
packages/modules/quote_requests/src/admin/lines/
  useLineCatalog.ts            # fetch GET :id/line-catalog, POST line-catalog for unsaved product keys; cache by key
  LineIdentityCell.tsx         # thumbnail (or placeholder) + name + variant + product code + product link (catalog:read)
  LineAttributeCells.tsx       # one <td> per configured column; empty cell when null
  LineDescriptionField.tsx     # textarea, 2000 counter, error slot (Modify + create)
  LineTexts.tsx                # read view: customer note (unchanged) + labelled description
  SeparatorRow.tsx             # read: full-width title row; edit: title input (1–120), handle, move menu, remove
  separators.ts                # pure: interleave for display, draft ops (insert/rename/move/remove), body mapping
  kind-summary.ts              # pure: per-kind value/quantity (R-13)
  KindSummary.tsx              # table under the totals; hidden when kind is null
  AccessorySuggestions.tsx     # non-modal panel after an add; per-accessory quantity + Add; dismiss
  useAccessorySuggestions.ts   # POST accessory-suggestions for the batch just added
```

Settings (Q-11, research R-6):

```text
packages/modules/settings/src/admin/components/SettingRowEditor.tsx   # referenceSource set → zone settings.setting.input; read-only fallback
packages/contracts/src/admin-contributions.ts                         # 'settings.setting.input' + SettingsSettingInputZoneProps
packages/modules/catalog/src/admin/zones/AttributeReferenceInput.tsx  # the catalogue attribute picker (contracts/catalog.md §4)
```

`SettingsSettingInputZoneProps`:

```ts
export interface SettingsSettingInputZoneProps {
  readonly settingCode: string;                 // matchable
  readonly ownerModule: string;                 // matchable
  readonly referenceSource: string;             // matchable, e.g. 'catalog.attribute'
  readonly referenceFilter: string | null;
  readonly multiple: boolean;                   // valueType === 'string_list'
  readonly value: string | readonly string[];   // string when !multiple ('' = none), string[] when multiple
  readonly onChange: (next: string | readonly string[]) => void; // the host saves; the contributor never does
  readonly readOnly: boolean;                   // no settings:write, or inherited channel view
  readonly describedById: string | undefined;   // the row's error/description id, for aria-describedby
}
```

- There is no `invalid` prop. A server refusal (`SETTING_VALUE_SHAPE_MISMATCH`, `VALIDATION_FAILED`)
  surfaces at the page's Save, as for every setting row.
- The picker owns no quote copy. The more-than-4-columns hint and the no-kind-attribute hint are part
  of the `quote_requests` setting descriptions (data-model §1.5), which the row already shows.
- Entries are trimmed keys. A whitespace-only or padded key is refused by the platform with
  `SETTING_VALUE_SHAPE_MISMATCH`.
- The host mounts `<AdminZone name="settings.setting.input">`. It first probes with `useAdminZone`
  (precedents `ProjectDetail.tsx` L90 and `ProductAttributesTab.tsx` L124), so no kit change is needed.
- When the probe is empty, the host shows the stored count with the single key `settingReference.count`
  ("Chosen: {count}" / "Wybrano: {count}"; `settingReference.none` when empty) and the reason "The list of attributes is not
  available to you". For the 208 settings, the probe is empty only when the admin lacks `catalog:read`:
  `quote_requests` depends on `catalog`, so the rows are gone while `catalog` is off. It offers no editable field and no Reset. Copy goes in
  `packages/modules/settings/i18n/{en,pl}.json` under `settingReference.*`.

## 2. Screens

| Screen | Changes |
| --- | --- |
| `RfqDetail.tsx` read view (L1118–1248) | The inline table body moves to `QuoteLinesReadTable` in `lines/`. Columns: identity (thumbnail, name, code, link), configured attribute columns, then today's columns. Separators interleaved as `SeparatorRow`. `LineTexts` under each line. The no-fixed-price marker stays on the line as today. `KindSummary` under the totals. |
| `RfqDetail.tsx` `ModifyCard` | `renderLine` uses `LineIdentityCell`, `LineAttributeCells` and `LineDescriptionField`. The `LineGroupsEditor` line list carries separators as lines of kind `separator` (see §3). Per section footer: *Add products* (dialog with `quantities`, `attributeFilters`, `alreadyAddedSelectable`, `showNoFixedPriceMarker`) beside today's *Add line*, plus *Add separator*. `KindSummary` follows the draft. Body adds `lineDescription` and `separators`. `AccessorySuggestions` after any add. |
| `RfqCreatePage.tsx` | Same `renderLine` pieces, description field, separators, dialog flags, quantities from the picker, suggestions, kind summary. |
| Product editor (catalog) | `accessory` link sub-table (contracts/catalog.md §1.2). |
| Generic Settings screen | Two rows from the manifest, each edited through `settings.setting.input` → `AttributeReferenceInput` (Q-11). An entry that has become unavailable stays listed and marked until it is removed. |
| `RfqHistory.tsx` | Five new change sentences. |

## 2a. Admin line table layout (Q-16, U1, U2)

- `QuoteLinesReadTable` and the *Modify* editor take `columnCount = base + attributeColumns.length` and
  pass it to every spanning row: group heading, separator, section totals and grand total. The read
  view's hard-coded `colSpan` values (RfqDetail L1134, L1197, L1220, L1228, L1238) go away.
- The identity column is `sticky left-0 bg-background`, and the line total is `sticky right-0 bg-background`.
- Each attribute column has `min-w-[8rem]`. The table sits in an `overflow-x-auto` container with a
  visible scroll affordance (an edge shadow while more content is off-screen).
- Price columns are not merged in this spec.
- There is no column cap (Q-16). The columns setting's description says the table scrolls horizontally
  beyond 4 columns.
- A separator in a group with no product line shows the cue "Hidden from the customer: empty group".
- A hidden product's line, or a hidden variant's (Q-13), renders like a deleted product's: placeholder, no attribute values,
  no link, the stored name. It counts under *Unclassified* in the kind summary.

## 3. `LineGroupsEditor` and separators

The editor is domain-free and already takes caller-rendered lines. Separators join `lines` as
`{ key, groupKey, kind: 'separator' }` rows. The caller's `renderLine` returns one spanning cell for
them in table layout (`columnCount`). The editor needs one change, in
`AK/line-groups/LineGroupsEditor.tsx`: an optional `isSpanning?: (line) => boolean`, so it does not
wrap a spanning row's cells with the default cell padding. Drag, keyboard and *Move to group* work
unchanged (FR-022). `renderSummary` receives every line of the section, separators included;
`quote_requests`' summary filters them out.

`separators.ts` maps the editor's flat list back to the body: product lines in order → `items`; each
separator → `{ id?, title, groupKey, lineIndex = number of product lines before it in its section }`.

`SplitLineDialog` is not offered on a separator row.

## 4. Storefront

- `storefront/lib/api/rfq.ts`: `RfqItem.lineDescription?: string | null`; `RfqDetail.separators?: RfqSeparator[]`.
- `storefront/components/line-groups/GroupedLineRows.tsx`: optional `separators` prop, interleaved by
  `interleaveSeparators` (from contracts) in both the grouped and the flat branch. A separator row is
  `<tr className="line-separator"><th colSpan={columnCount} scope="rowgroup">{title}</th></tr>`.
  Styling uses the **storefront** tokens of `storefront/app/globals.css` (`text-fg`, `border-line`,
  `text-muted`, `bg-surface-alt`); the admin names `text-foreground` / `border-border` do not exist there
  (U3).
  - Band: `bg-surface-alt text-fg font-semibold text-sm border-y border-line px-4 py-2 text-left
    break-words`.
  - It is visually weaker than the group heading, and a 120-character title wraps at 360 px.
  - `GroupedLineRows` has no mobile card variant: it is table rows only, inside the page's own scroll.
    So the separator row is the mobile rendering too, and T055 asserts that it wraps.
- `storefront/app/(account)/quote-requests/[id]/page.tsx` (L276): under the note, the description with
  label `account.quote.lineDescriptionLabel` (en/pl in `storefront/lib/i18n/messages/account.ts`);
  the note comes first. The label is "Seller's note:" / "Opis od sprzedawcy:", an owner decision. The PDF
  keeps "Description" / "Opis".
- Hiding a separator whose group has no product line is owned by the contracts helper
  `interleaveSeparators(sections, separators, { omitEmptyGroups: true })`. The storefront and the PDF call
  it, and neither re-implements the rule.
- `storefront/components/rfq/RfqDraftView.tsx` is unchanged. It is the browser-held basket of an unsent
  request and has no server lines, so there is nothing to show. Its submit body carries neither field
  (pinned by T057).
- A separator in a group that holds no product line is hidden together with that group on the offer
  (FR-023 as amended). The Admin UI still shows it.
- No raw colour class on the offer's separator row or description label.

## 5. Copy (en / pl), module bundle `QR/i18n/*.json` unless noted

Keys under `quoteLines.*`: `description.label`, `description.placeholder`, `description.tooLong`,
`description.customerNoteLabel`, `separator.add`, `separator.titleLabel`, `separator.titleRequired`,
`separator.remove`, `separator.ariaRow`, `identity.productCode`, `identity.openProduct`,
`identity.noImage`, `kindSummary.title`, `kindSummary.unclassified`, `kindSummary.value`,
`kindSummary.quantity`, `kindSummary.pricedLinesTotal`, `accessories.title`, `accessories.suggestedBy`, `accessories.alreadyOnQuote`,
`accessories.add`, `accessories.dismiss`, `picker.addProducts`; history
`rfq.detail.history.change.{line_description,separator_added,separator_removed,separator_renamed,separator_group}`;
`settingLabels.quote_requests.line_attribute_columns.{name,description}`,
`settingLabels.quote_requests.kind_attribute.{name,description}`.

Kit strings (`core` bundle, `packages/modules/_i18n/i18n/{en,pl}.json`, published as
`@endora-commerce/mod-i18n`):
- `productBrowser.quantity`, `productBrowser.quantityInvalid`, `productBrowser.selectionView`,
  `productBrowser.alreadyAddedMarker`;
- `productBrowser.filters.{title,productGroup,variantGroup,yes,no,valuePlaceholder,clearAll,remove,noMatches}`.

Settings strings: `packages/modules/settings/i18n/{en,pl}.json` `settingReference.{count,none,unavailableReason,allChannelsOnly}`.
Catalogue picker strings: `CAT/i18n/{en,pl}.json` `settingsAttributeInput.{search,add,remove,moveUp,moveDown,clear,unavailable,noResults}`.

Every key listed in this section is created in **both** `en` and `pl` by the task that first uses it
(tasks name them).
