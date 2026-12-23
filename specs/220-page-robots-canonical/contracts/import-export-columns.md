# Contract: import and export columns (after spec 216 ships)

Ruling OQ-4: the columns are defined here and shipped in PR-6 (with its documentation
updates, English and Polish), which waits for
`specs/216-seo-metadata-import-export/` to be merged. Until then spec 216's rule stands: `robots`,
`canonical` and `seo:robots` columns are unknown and refuse the file (216 spec, ruling OQ-3), and spec
216's sheet is not edited by any other PR of this feature.

## 1. SEO sheet (`seo_meta`, categories and CMS pages)

Two optional columns, after `ogImageUrl`, exported always:

| Column | Cell | Rule |
| --- | --- | --- |
| `robots` | `INDEX, FOLLOW` \| `NOINDEX, FOLLOW` \| `INDEX, NOFOLLOW` \| `NOINDEX, NOFOLLOW` (case-insensitive on import, written upper case) | else cell refused `invalid_robots` |
| `canonical` | the `directives-api.md` §1 cell: `self`, `<entityType>:<uuid>`, or a storefront path with its language prefix (`/en/c/drills`) | refused per cell with the §1 problem behind `canonical_`: `canonical_malformed` (an absolute address included), `canonical_unsafe_path`, `canonical_has_query`, `canonical_protected_path`, `canonical_too_long`; `canonical_target_self` and `canonical_target_missing` likewise, in the dry run too. A path in another language than the row's is accepted and is simply not active there (`target_language` in the editor's status). A path is imported as written and never rewritten to an identity, whether or not it is a page's address (ruling OQ-1); the dry run does not resolve it, because the answer differs per channel and may change later |

Spec 216's cell grammar applies unchanged: empty = no change, `INHERIT` = remove the value, `NULL` =
refused `not_emptyable`. A row whose resulting override holds no field (directives included) removes
the override. The export writes the identity form for identity targets and the stored path for paths
(never the page a path resolves to),
so export → import of an unchanged file changes nothing (216 SC-equivalent).

## 2. Products file

Scoped columns `seo:robots` and `seo:canonical`, with spec 216's scope suffix grammar (Global, Channel,
Channel × language — 214's grammar as 216 adopted it), same cells as §1, written through
`catalogBulkImportPort.importProducts` → `seoProductMetaWritePort` (the path spec 216 uses for
the five metadata fields) and refused per cell with the codes of §1, `invalid_robots` included, gated by the same import-profile opt-in as the other `seo:*` columns.

**Global cannot be cleared with `INHERIT`**: spec 174 refuses `inherit` at a product's Global scope
for every field (`inherit_at_global`), and spec 216 reports such a cell as refused. At Global the
neutral values reset a directive — `INDEX, FOLLOW` for `seo:robots`, `self` for `seo:canonical` — and
behave exactly as no value (`directives-api.md` §3). The module documentation and the column help say
so.

## 3. Audit and undo

As spec 216 defines them, unchanged:

- **SEO sheet**: one audited Command per import run, **undoable as a whole**; the directive values appear
  in the rows' before and after states.
- **Products file**: written through the product's scoped save per row; **no whole-import undo**
  (216 FR-033) — the documentation advises exporting before importing, as 216 does.
