---
'@endora-commerce/mod-seo': minor
'@endora-commerce/mod-catalog': minor
---

The SEO screen's editor of a category or CMS page has an *Indexing* section per language: the robots directive and the canonical page of the language row, saved with its metadata by `PUT /api/v1/admin/seo/meta/:entityType/:entityId`.

- Only what the operator changed is sent, the metadata fields included: a save never re-checks a stored canonical, and never writes an old title or description over one somebody else has saved since.
- A canonical refused with `422 SEO_CANONICAL_INVALID` shows its `details.reason` beside the field; an unknown reason is shown as refused, without a reason. After a refusal the screen says that nothing was saved, and the focus moves to the refused control.
- A warning when a `noindex` page names a canonical page; where the canonical applies, per channel and language, from the `GET`'s `directives.status`, and an alert when the CMS page is the home page, whose directives have no effect; where it is the home page on some sales channels only, the alert names them. The two fields are stacked, without source badges: the screen edits one row.
- While the form has unsaved changes the status list says it shows the saved settings; a validation refusal of `robots` is the robots select's error, worded by the screen (`directives.problem.robots_invalid`), not by the server.
- *Use inherited* names the two directives among what it removes. The screen still takes `catalog:write`; should the section ever be shown without it, it is read-only.
- New bundle keys `directives.screen.title`, `.hint`, `.home`, `.homeOn`, `.refused`, `.readOnly` (English and Polish).

In both directive editors (this screen and the product editor's SEO tab):

- The robots choices say what they do in plain words, with the stored token in brackets (`Keep out of search, follow links (NOINDEX, FOLLOW)`).
- `CanonicalTargetField`: a refusal under *This page* or *Not set* is the kind select's error (`aria-invalid`, `aria-describedby`) rather than a paragraph beside it.
- A kind of canonical page chosen without its page or path says that nothing is chosen yet and the saved setting stays (new key `directives.canonical.pending`).
- The product tab's *In force here* note names an inherited canonical page by its name (new key `directives.canonical.named`).
- No channel id is shown while the channel names load: one placeholder row per status row, in a busy region (`DirectiveStatusSkeleton`).
- A refused robots choice reads `directives.problem.robots_invalid` in the product tab too.
- `CanonicalTargetField` takes `source` and shows where the canonical in force comes from, as `RobotsSelect` does. Both take `describedBy`, and both badges describe their control, as the product tab's *In force here* notes do.
- `DirectiveStatusList` takes `labelledBy`: the host's heading names the list instead of a second copy of its text.

`@endora-commerce/mod-catalog`: the Polish label of the scope overview's robots field is *Dyrektywa dla robotów*, the name the SEO editors use.

In Polish, the *Default robots* setting is named *Domyślna dyrektywa dla robotów* (`settingLabels.seo.default_robots.name`), and the texts that quote it follow.
