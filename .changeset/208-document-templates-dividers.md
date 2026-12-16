---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-document-templates": minor
---

A line collection may declare divider rows, and stored quote request templates gain the line description (`specs/208-quote-line-editing/`). Additive.

- Contracts: `DocumentCollectionDeclaration.dividers?(data)`, `documentItemDividerSchema` / `DocumentItemDivider` (`key`, `label`, `sectionKey`, `beforeItemIndex`) and the pure `placeDocumentDividers`, shared by the renderer and the editor canvas. A type's collection detail gains `sampleDividers` (default empty).
- The Line items table prints each divider as one bold row spanning the table, its label as typed (never interpolated), before its line or at the end of its section — with *Document's groups* and with *No grouping*, never in a table grouped by a field. A collection whose `dividers` throws or answers an invalid list is logged and printed without dividers.

**Upgrade note.** A data migration adds `{ field: 'lineDescription', label: 'Description' | 'Opis', visibleWhen: has_value }` to the detail row of every stored `quote_requests.quote_request` template's Line items table, after its `lineNote` entry or at the end, bumping the template's version. It does so **only where the detail row is switched on and holds fewer than 8 entries**. A template whose detail row is **off, absent or full** is left unchanged and its id is named in a `NOTICE` during the migration: add *Description* to that template's detail row by hand if the description should print there. A second run changes nothing; `down()` restores nothing.
