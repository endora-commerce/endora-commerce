---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-quote-requests": minor
"@endora-commerce/mod-i18n": minor
---

A quote line can carry the representative's description, and a quote can hold titled separators among its lines (`specs/208-quote-line-editing/`). Additive; nothing is renamed or removed.

- The admin create and modify bodies (`POST` / `PATCH /api/v1/admin/quote-requests`) accept per line `lineDescription` (trimmed, up to 2 000 characters, `null` clears) and a `separators` list (`{ id?, title, groupKey, lineIndex }`, at most 100, the whole set). Without `separators` the stored ones are kept and re-anchored to their lines. A `lineIndex` past its section, a `groupKey` naming no group, an `id` that is not this quote's separator, and `separators` without `items` answer `400` at the field's path.
- Every reply carries per line `lineDescription` and the top-level `separators` (`{ id, title, groupId, lineIndex, ordinal }`); the customer reply leaves out the separators of a group with no line. Customer writes are unchanged: a customer body carrying either stores nothing.
- New table `quote_request_separators` (migration in this module). Revisions record the separators and each line's description; the history lists description and separator changes (new core bundle keys, en and pl). The `quote_request.modify` and `quote_request.create_on_behalf` audit states gain `separatorCount` and `lineDescriptionCount`, never the text.
- The quote PDF's lines collection gains the `lineDescription` field and declares the separators as divider rows; the built-in layout prints the description after the customer's note.
- Contracts: new `separatorInputSchema`, `QUOTE_SEPARATORS_MAX`, `SEPARATOR_TITLE_MAX`, `QUOTE_LINE_DESCRIPTION_MAX`, `quoteRequestSeparatorSchema`, `interleaveSeparators` (with `omitEmptyGroups`, which drops rather than re-homes the separators of a section holding no line), `separatorsInLineSections` and the history change kinds `line_description` and `separator_*`. A line description is trimmed before its length is checked.

**Upgrade note.** Until the admin quote editing screens ship, descriptions and separators can be set through the admin API only (the create and modify bodies above); the admin quote screens do not edit them yet. The history reads a revision recorded before the upgrade as having no separators, so the first separator added to an older quote is listed as *separator added*.
