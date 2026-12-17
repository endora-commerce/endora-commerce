# Contract: the categories file with URL keys

Adapter: `packages/modules/import_export/src/backend/services/adapters/categories.adapter.ts`.
Grammar helpers shared with the products file (`products-csv-grammar.ts`: channel code
`[A-Za-z0-9_.-]{1,100}`, language `[A-Za-z]{2,3}(-[A-Za-z]{2})?`, case-insensitive comparison).

## Columns

| Column | Export | Import | Meaning |
| --- | --- | --- | --- |
| `id` | yes | optional | when present and naming a live category, the row is matched by id ([OQ-3]); an unknown id is a row error |
| `slug` | yes | required (or `urlKey`) | the **Global URL key**; the row's key when there is no `id`; with an `id`, a different value renames the Global key |
| `urlKey` | no | alias of `slug` ([OQ-3]) | a file with both `slug` and `urlKey` is refused |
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
in integration mode, emitting `category.url_keys.updated.v1` once per touched category and spec
213's move event per changed effective address.

## Round trip

Export → import unchanged ⇒ `imported = rows`, no key written, no audit of keys, no event
(SC-006).
