---
'@endora-commerce/mod-seo': minor
'@endora-commerce/mod-catalog': minor
---

The SEO screen's editor of a category or CMS page has an *Indexing* section per language: the robots directive and the canonical page of the language row, saved with its metadata by `PUT /api/v1/admin/seo/meta/:entityType/:entityId`.

- Only a directive the operator changed is sent (`robots` / `canonical`), so saving the metadata never rewrites or re-checks a stored canonical, and saving a directive keeps the metadata.
- A canonical refused with `422 SEO_CANONICAL_INVALID` shows its `details.reason` beside the field; an unknown reason is shown as refused, without a reason.
- A warning when a `noindex` page names a canonical page; where the canonical applies, per channel and language, from the `GET`'s `directives.status`, and a note when the CMS page is the home page, whose directives have no effect.
- While the form has unsaved changes the status list says it shows the saved settings; a validation refusal of `robots` is the robots select's error.
- *Use inherited* names the two directives among what it removes. Without `catalog:write` the section is read-only.
- New bundle keys `directives.screen.title`, `.hint`, `.home`, `.readOnly` (English and Polish).

In both directive editors (this screen and the product editor's SEO tab):

- The robots choices say what they do in plain words, with the stored token in brackets (`Keep out of search, follow links (NOINDEX, FOLLOW)`).
- `CanonicalTargetField`: a refusal under *This page* or *Not set* is the kind select's error (`aria-invalid`, `aria-describedby`) rather than a paragraph beside it.
- The product tab's *In force here* note names an inherited canonical page by its name (new key `directives.canonical.named`).
- No channel id is shown while the channel names load.
- `CanonicalTargetField` takes `source` and shows where the canonical in force comes from, as `RobotsSelect` does.
- `DirectiveStatusList` takes `labelledBy`: the host's heading names the list instead of a second copy of its text.

`@endora-commerce/mod-catalog`: the Polish label of the scope overview's robots field is *Dyrektywa dla robotów*, the name the SEO editors use.
