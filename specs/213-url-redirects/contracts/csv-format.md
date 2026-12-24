# Contract: the URL redirects CSV (import/export centre entity `url-redirects`)

Parsed with `parseCsv` (`packages/contracts/src/csv-codec.ts:25`), UTF-8, header row required, column
order free, unknown columns refused. Written with `csvCell` (`packages/contracts/src/csv-cell.ts`),
which prefixes an apostrophe to a cell beginning with `=`, `+`, `-`, `@`, a tab or a carriage return;
on import **every** cell goes through its inverse `readCsvCell` before validation, so an exported
file re-imports unchanged (US2 scenario 9) — a `note` such as `-old campaign` survives the round
trip, and a source or target never begins with one of those characters anyway. Zod row schema `urlRedirectCsvRowSchema` in
`packages/contracts/src/url-redirects.ts`. At most 100 000 data rows per file.

| Column | Required | Values | Default |
| --- | --- | --- | --- |
| `action` | no | `upsert` \| `delete` | `upsert` |
| `channel` | no | sales channel **code**; empty = all channels | empty |
| `language` | no | language code of the channel; empty = raw browser path | empty |
| `match` | no | `exact` \| `prefix` \| `pattern` | `exact` |
| `source` | yes | path (with `?query` when `query` = `match`) or pattern | — |
| `query` | no | `ignore` \| `pass` \| `match` | `ignore` |
| `applies` | no | `always` \| `if_not_found` | `always` |
| `status` | no | `301` \| `302` \| `307` \| `308` \| `410` | `301` |
| `target_type` | only for a target that is neither a path nor a full URL (issue #3129) | `path` \| `url` \| `product` \| `category` \| `cms_page` \| `blog_post` \| `blog_category` \| any registered type | read from `target`: `path` when it begins with `/`, `url` when it begins with `http://` or `https://` |
| `target` | yes unless `status` = 410 | path; `https://` URL; entity id (uuid) or business key: product SKU, category slug path (`tools/drills`) or a bare category Global key (`drills`, unique once spec 214 lands; a value without `/` is tried as a Global key first, then as a one-segment slug path), CMS page slug, blog slug — resolved only among entities the importing administrator may see; a hidden one is `URL_REDIRECT_TARGET_ENTITY_NOT_FOUND`, the same as a missing one | — |
| `keep_remainder` | no | `true` \| `false` (prefix only) | `false` |
| `enabled` | no | `true` \| `false` | `true` |
| `note` | no | ≤ 500 characters | empty |
| `origin` | export only | `manual` \| `import` \| `automatic` \| `not_found_log` \| `product` \| `blog` | — |
| `id` | export only | rule id | — |

**Natural key** (upsert/delete matching): `channel`, `language`, `match`, normalised `source` (incl.
its query for `match`). `id` is informative on export and ignored on import.

**A row without `target_type`** (issue #3129; the column or the cell absent, `status` not 410): the
type is read from `target` as above, and the row then meets every check a row naming that type
meets — `//host/x` is a path that the validator refuses, not a full URL. Any other target is refused
with `TARGET_TYPE_REQUIRED`, `details.column` = `target_type`, and a sentence naming the values. An
explicit `target_type` always wins. The export always writes the column.

**Read-only rows**: exported rows with `origin` `product` or `blog` (the platform's own former keys)
are skipped on import and counted as `skipped_read_only`.

**Dry-run report** (`UrlRedirectImportReport`): `{ created, updated, unchanged, deleted, skipped,
refused, rows: [{ line, outcome: 'created' | 'updated' | 'unchanged' | 'deleted' | 'refused' |
'skipped_read_only', code?, details?, message?, warnings?: string[], warningMessages?: [{ code,
message }] }] }` — refusal codes are the error codes
of `admin-api.md` §5 plus `DUPLICATE_IN_FILE` and `TARGET_TYPE_REQUIRED` — a regex-looking source is refused per row with
`URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED` and its sentence (Ruling OQ-2), never imported as a literal; the rows list is truncated after 5 000 refusals and
warnings with a count, as the products report is. With `flattenChains`, flattened rows report
`updated` with warning `CHAIN_FLATTENED` and the final target.

**Sentences** (T081a; `specs/conventions/module-i18n.md`, case 1): `message` is the refusal in the
request's language and `warningMessages` each warning's sentence in it, in the order of `warnings`.
`importRules` takes the language as `options.language` (`TranslationLanguage`; English when absent);
the import centre passes the one the error envelope resolves for the request (feature 155,
`request.responseLanguage()`). `url_redirects` reads them from its own bundle — `errors.<CODE>`, or
`errors.<CODE>.<token>` when `details.code` names a token the bundle has; `import.refusal.<CODE>`
for `DUPLICATE_IN_FILE`, `TARGET_TYPE_REQUIRED` and `UNKNOWN_SALES_CHANNEL`; `warnings.<CODE>` — and falls back to the
English of `issues.ts` for a key the bundle lacks. The stable `code` and `warnings` stay beside the
sentences in every language: an integrator branches on the codes, never on the text.

**Export**: filters as the rule list (`channel`, `language`, `origin`, `enabled`); rows ordered by
channel, language, match type, source; entity targets exported as `target_type` + entity **id**
(stable), never the business key. Rules whose entity target the exporting administrator may not see
are omitted and their number reported (`omittedNotVisible`), so no hidden entity's id leaves through
the file.
