# Contract: the categories file with URL keys

Adapter: `packages/modules/import_export/src/backend/services/adapters/categories.adapter.ts`.
Grammar helpers shared with the products file (`products-csv-grammar.ts`: channel code
`[A-Za-z0-9_.-]{1,100}`, language `[A-Za-z]{2,3}(-[A-Za-z]{2})?`, case-insensitive comparison).

## Columns

| Column | Export | Import | Meaning |
| --- | --- | --- | --- |
| `id` | yes (always — held by a test, ruling OQ-3) | optional | when present and naming a live category, the row is matched by id (ruling OQ-3); an unknown id is a row error |
| `slug` | yes | required (or `urlKey`) | the **Global URL key**; the row's key when there is no `id`; with an `id`, a different value renames the Global key |
| `urlKey` | no | alias of `slug` (ruling OQ-3) | a file with both `slug` and `urlKey` is refused as a whole, nothing written |
| `parent_slug` | yes | required | unchanged (the parent's Global key; empty = root) |
| `sort_order`, `name_en`, `is_active` | yes | as today | unchanged |
| `urlKey@<channel code>` | one per sales channel | optional | the Channel key |
| `urlKey@<channel code>/<language>` | one per channel language | optional | the Channel × language key |

Export order of the new columns: channels by code, each channel's column followed by its languages
in channel order. A cell holds the category's **own** key at that scope, empty when it inherits.

## Cells of a `urlKey@…` column

| Cell | Effect |
| --- | --- |
| a key | set (normalised: NFC, lower case; grammar of `admin-api.md` §1) |
| `INHERIT` | remove the own key (the scope inherits again) |
| empty | no change |
| `NULL` | row error `VALIDATION_FAILED` — a key is never null |

The formula guard applies both ways (keys cannot start with `=`, `+`, `-`, `@` anyway).

## File and row refusals

| What | Level | Code / reason |
| --- | --- | --- |
| a header naming an unknown channel code or a language the channel does not offer | file (nothing written) | `unknown channel <code>` / `language <x> is not offered by <code>` |
| the same scope twice after normalisation; `slug` and `urlKey` both present | file | `duplicate column` |
| an `id` naming no live category; an unknown `parent_slug`; `NULL` in a key cell; a taken Global key on a new category | row (the file is not applied — today's all-or-nothing) | as today, plus `CATEGORY_SLUG_TAKEN` |
| a taken Channel or Channel × language key; a taken Global key on a rename | cell — `fieldErrors[{ index, column, code: 'CATEGORY_URL_KEY_TAKEN' \| 'CATEGORY_SLUG_TAKEN' }]` | the key is not written; the rest applies |
| more than 1 000 new keys in one file | cell, beyond the 1 000th | `fieldErrors` code `limit_reached` (the product issue kind and limit, `URL_KEYS_PER_RUN_MAX`) |

The import is still one Command (`catalog.categories.import`), now applying keys through the writer
in integration mode, emitting `category.url_keys.updated.v1` once per touched category (which spec
213 observes; no move event exists).

## Warnings (ruling OQ-4a)

While `url_redirects` is present, a written key whose address is the exact source of an enabled rule
on that channel (not targeting this category) adds
`warnings[{ kind: 'url_key_shadows_redirect', index, column, key, ruleIds }]` to the report. The key
is written; the row and the file apply. With `url_redirects` absent nothing is checked. The check is
one `rulesAtSources` call per channel for the whole file, before the import's Command.

## Round trip

Export → import unchanged ⇒ every row matched by `id`, `imported = rows`, no key written, no audit
of keys, no event (SC-006).
