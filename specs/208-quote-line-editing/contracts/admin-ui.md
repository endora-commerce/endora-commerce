# Contract: admin and storefront UI

UX rules: `.claude/skills/ux-laws/SKILL.md`. The designer owns final copy and layout. This file
fixes structure, files and behaviour only.

## 1. New files (keep page edits to wiring; 202 conflicts — research R-14)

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
packages/modules/quote_requests/src/admin/zones/AttributeSettingPreview.tsx   # settings.setting.after
```

## 2. Screens

| Screen | Changes |
| --- | --- |
| `RfqDetail.tsx` read view (L1076–1200) | The inline table body moves to `QuoteLinesReadTable` in `lines/`. Columns: identity (thumbnail, name, code, link), configured attribute columns, then today's columns. Separators interleaved as `SeparatorRow`. `LineTexts` under each line. `KindSummary` under the totals. |
| `RfqDetail.tsx` `ModifyCard` | `renderLine` uses `LineIdentityCell`, `LineAttributeCells` and `LineDescriptionField`. The `LineGroupsEditor` line list carries separators as lines of kind `separator` (see §3). Per section footer: *Add products* (dialog with `quantities`, `attributeFilters`, `alreadyAddedSelectable`) beside today's *Add line*, plus *Add separator*. `KindSummary` follows the draft. Body adds `lineDescription` and `separators`. `AccessorySuggestions` after any add. |
| `RfqCreatePage.tsx` | Same `renderLine` pieces, description field, separators, dialog flags, quantities from the picker, suggestions, kind summary. |
| Product editor (catalog) | `accessory` link sub-table (contracts/catalog.md §1.2). |
| Generic Settings screen | Two rows from the manifest; `AttributeSettingPreview` under each. |
| `RfqHistory.tsx` | Five new change sentences. |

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
  Styling uses semantic tokens only (`text-foreground`, `border-border`); no raw colours.
- `storefront/app/(account)/quote-requests/[id]/page.tsx` (L276): under the note, the description with
  label `account.quote.lineDescriptionLabel` (en/pl in `storefront/lib/i18n/messages/account.ts`); the
  note comes first.
- `storefront/components/rfq/RfqDraftView.tsx`: separators shown read-only at their positions. The
  description is shown read-only. Neither is editable and neither is sent.

## 5. Copy (en / pl), module bundle `QR/i18n/*.json` unless noted

Keys under `quoteLines.*`: `description.label`, `description.placeholder`, `description.tooLong`,
`description.customerNoteLabel`, `separator.add`, `separator.titleLabel`, `separator.titleRequired`,
`separator.remove`, `separator.ariaRow`, `identity.productCode`, `identity.openProduct`,
`identity.noImage`, `kindSummary.title`, `kindSummary.unclassified`, `kindSummary.value`,
`kindSummary.quantity`, `accessories.title`, `accessories.suggestedBy`, `accessories.alreadyOnQuote`,
`accessories.add`, `accessories.dismiss`, `picker.addProducts`, `settingsPreview.*`; history
`rfq.detail.history.change.{line_description,separator_added,separator_removed,separator_renamed,separator_group}`;
`settingLabels.quote_requests.line_attribute_columns.{name,description}`,
`settingLabels.quote_requests.kind_attribute.{name,description}`.

Kit strings (`core` bundle, `packages/modules/_i18n/i18n/*.json`): `productBrowser.quantity`,
`productBrowser.quantityInvalid`, `productBrowser.selectionView`, `productBrowser.filters.*`,
`productBrowser.alreadyAddedMarker`.
