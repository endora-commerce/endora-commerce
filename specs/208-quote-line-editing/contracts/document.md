# Contract: quote PDF — description value and separator dividers

## 1. Line value `lineDescription` (`quote_requests`)

- `QR/backend/document/quote-lines.ts` `LINE_FIELDS`: `{ path: 'lineDescription', kind: 'text', group: 'line' }`
  inserted directly after `lineNote`. `quote-lines.test.ts` (L246–252) pins the new ordered list.
- `quoteLineItems` sets `lineDescription: text(line.lineDescription)` (blank → `null`).
- Labels in `texts.ts` `fields.lineDescription`: en `Description`, pl `Opis`. The sample value is in
  `texts.ts` `sample.lineDescription`; `sample.ts` sets it on one sample line.
- Data contract (`quoteRequestDocumentDataSchema`, `CT/quote-requests.ts` ~L1983): line gains
  `lineDescription: z.string().nullable()`. Document gains
  `separators: z.array(z.object({ id, title, groupId: uuid|null, lineIndex, ordinal })).default([])`.
- Built-in layout detail row:
  `entries: [{ field: 'lineNote', label: '', … }, { field: 'lineDescription', label: '<Description|Opis>', visibleWhen: { op: 'has_value' } }]`.
  The customer's note prints first (spec assumption).

## 2. Dividers (`document_templates`, generic)

- `DocumentItemDivider` (data-model §3.2) and an optional registration hook
  `dividers?: (data) => DocumentItemDivider[]` on a collection. The quote collection implements it
  from `data.separators` and the arranged sections:
  - `beforeItemIndex` = the global index of the `lineIndex`-th line of that section in
    `flattenSections` order, or the index after the section's last line when
    `lineIndex = k`;
  - `sectionKey` = the group id or `DOCUMENT_UNGROUPED_SECTION_KEY`.

  Separators of a section with no product line are not emitted.
- `renderItemsTable` (`DT/backend/rendering/items-table.ts`):

  | Grouping mode | Dividers |
  | --- | --- |
  | sections (printed) | inside their section, before item `beforeItemIndex`; those at the section end go after its last item, before the section totals row |
  | flat (`none`, or sections not printable) | in global order before item `beforeItemIndex`; trailing ones after the last item |
  | field (`itemsTableGroupingMode === 'field'`, any field incl. `attributes.*`) | **omitted** |

  Row shape: one cell `{ text: label, colSpan: n, bold: true }` + `spanned(n - 1)`, using the table's
  heading style (as the section heading row, L368–376) but without the fill, so it reads lighter than a
  group. Dividers are not counted by row numbers, `showItemCount`, subtotals or `sumDocumentValues`.
- The canvas (`DT/admin/blocks/items-table/canvas.tsx`) renders `sampleDividers` with the same rules,
  so the editor shows a separator.

## 3. Existing templates (R-12)

Data rewrite in `DT/migrations/<stamp>_document_templates_quote_line_description_detail.ts`, rules in
research R-12. Proven by `backend/test/integration/document_templates/quote-line-description-detail-migration.test.ts` [PG]:
- entry inserted after `lineNote`;
- appended when `lineNote` is absent;
- `enabled: false` → unchanged (FR-002 as amended);
- no `detailRow` → unchanged, and no row is created (FR-002 as amended);
- 8 entries → unchanged;
- the ids of the rows left unchanged because their row was off, absent or full are logged;
- already present → unchanged and `version` unchanged;
- a non-quote `document_type` → unchanged;
- `zones` walked;
- `pl-PL` tree gets `Opis`, others `Description`;
- second run is a no-op.

The release note required by FR-002 goes in two places, `.changeset/208-document-templates-dividers.md`
and `packages/modules/document_templates/docs/document-templates.md` (plus its pl materialisation). It
says that a template whose line detail row is switched off, absent or full (8 entries) did not get the
description, and that the operator adds it by hand.
