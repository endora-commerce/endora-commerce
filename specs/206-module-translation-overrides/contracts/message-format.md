# Contract: message format, validation and rendering (WP-1)

The single statement of what a translatable message is. Implemented once, as pure functions with no
dependency, in `packages/contracts/src/translation-messages.ts` (exported from the package root), so
the backend, `@endora-commerce/admin-kit` and the storefront run the **same** parser and validator.
Zod schemas for the shapes below live in `packages/contracts/src/translation-overrides.ts`.

## 1. Message

A string. Two kinds of token, everything else is literal text:

- **Placeholder** `{name}` — `name` matches `\w+`. Filled in one pass; a value is inserted verbatim
  and never re-scanned; a missing value leaves `{name}` visible (today's behaviour of all three
  `interpolate` copies, which become calls to this module).
- **Tag** — `<b>`, `</b>`, `<i>`, `</i>`, `<link>`, `</link>`, `<link:NAME>`, `</link:NAME>` where
  `NAME` matches `[a-z][a-zA-Z0-9]*`. No attributes, no self-closing form. Tags must be balanced and
  properly nested; a `link` never contains a `link`. A `<` not starting one of these exact tokens is
  literal text **in a default**; in an **override** any `<` followed by a letter, `/` or `!` that is
  not a valid tag is refused (§ 4, `MARKUP_NOT_ALLOWED`), so a stray HTML tag can never pass.

`parseMessage(text) → { nodes, placeholders: Set<string>, tags: Multiset<TagName> }` or a parse
error. `TagName` is `b`, `i`, `link`, or `link:NAME`.

## 2. Plural group

A base key `K` whose entries are `K.zero|one|two|few|many|other` (the `carts` `_one` / `_other`
spelling is renamed in WP-1). A key is a group only when the **English source bundle** has `K.other`
and at least one other category sibling (`zero`, `one`, `two`, `few`, `many`); a lone `K.other` — an
enum label such as `kind.other`, looked up as `kind.${value}` — is an ordinary message, and so is a
`K.one` without `K.other` (ruled 2026-12-09, WP-1). The shape of a key, and so the plural
requirements of an override in any language, come from the source group, never from the target
language's keys (`isPluralGroup`, `isSourcePluralGroup`, `pluralGroupsOf`, `translationShapeOf`; `validateOverride`
treats a `plural` input as a message when its English reference is not a group). A key may not be both a
plain message and a group base. `requiredCategories(language)` =
`Intl.PluralRules(language).resolvedOptions().pluralCategories` when
`Intl.PluralRules.supportedLocalesOf([language]).length > 0`, else `['other']`.

## 3. Resolution helpers (behaviour every surface implements on top of its own lookup)

- `selectForm(group, count, language)` — the CLDR category of `count` under `language`'s rules, or
  `other` if the group lacks it.
- **Group fallback**: the resolver walks its language chain (reader's language, then English) and
  takes the **first language that has the group** (`K.other` present at any layer); the form is
  selected with *that* language's rules. Forms are never mixed across languages.
- `count` is always offered as a placeholder of a plural group and is formatted by the caller for the
  reader's locale.

## 4. Validation of an override — `validateOverride(input) → { errors[], warnings[] }`

Input: the target language, the shape, the submitted forms, and the key's **reference**: the parsed
defaults of its shipped languages (English and, if shipped, the target language), or English alone
for a language no module ships.

| Code | Kind | Condition |
| --- | --- | --- |
| `PLACEHOLDER_UNKNOWN` | error | a `{name}` not in the union of the reference's placeholders (+ `count` for a group) |
| `PLURAL_FORM_MISSING` | error | a category in `requiredCategories(language)` absent |
| `PLURAL_FORM_UNEXPECTED` | error | a category the language does not use |
| `MARKUP_NOT_ALLOWED` | error | an HTML-like tag that is not a valid tag token |
| `TAG_MALFORMED` | error | unbalanced, wrongly nested, a link inside a link |
| `TAG_SET_MISMATCH` | error | the tag multiset differs from the reference's (per form for a group); order and position are free |
| `EMPTY` | error | a form is the empty string |
| `TOO_LONG` | error | a form exceeds 2,000 characters |
| `PLACEHOLDER_OMITTED` | warning | a reference placeholder not used (except `count` in a `one` form, which is silent) |
| `LONGER_THAN_DEFAULT` | warning | more than twice the reference length |
| `LINE_BREAK_ADDED` | warning | a line break where the reference has none |

*Edge cases, as built:* a form of only whitespace is text, not `EMPTY`; there is no escape for a
literal brace, so `{name}` is always a placeholder; `fr`, `es`, `it` and `pt` require a `many` form,
because CLDR gives them one. A form longer than the limit is reported `TOO_LONG` and not parsed
further, and `TranslationFormsSchema` refuses it before validation.

The same function validates overlay override files in CI (WP-2's deployment-scoped test) and the CSV
import (WP-9). The HTTP layer maps a non-empty `errors[]` to 422 `TRANSLATION_OVERRIDE_INVALID` with
`details.findings`.

**Bundle rule (checked in CI, WP-1):** for every registered bundle key, all shipped languages agree on
the tag multiset; no default contains an invalid tag token.

## 5. Translation language

`TranslationLanguageSchema = z.string().regex(/^[a-z]{2,3}$/)` — a primary subtag. Whether a value is
*enabled* is a runtime fact (`_i18n`'s translation-language set), never a schema fact.
`translationLanguageOf(tag)` = lower-cased primary subtag. `SupportedLanguageSchema` keeps its
meaning: the languages modules ship bundles in (`en`, `pl`).

## 6. Rendering (`renderPlain`, `renderHtml`, React adapters)

| Surface | Function | `<b>` | `<i>` | `<link[:n]>` | Text nodes |
| --- | --- | --- | --- | --- | --- |
| Plain text (API `error.message`, notifications, titles, `aria-*`) | `renderPlain(nodes, values)` | text only | text only | text only | as is |
| E-mail HTML part | `renderHtml(nodes, values, links)` | `<strong>` | `<em>` | `<a href="{escaped links[n]}">`; a missing link renders text only | HTML-escaped; values escaped |
| E-mail text part | `renderPlain(nodes, values, { links })` | text | text | `text (url)` | as is |
| Admin (React) | `tRich(scope, key, { values, links })` in `@endora-commerce/admin-kit` | `<strong>` | `<em>` | `links[n](children)` — a render function the caller supplies (a router `Link`, an `<a>`) | React text nodes |
| Storefront (React) | `tRich(key, { values, links })` in `storefront/lib/i18n/` | `<strong>` | `<em>` | `links[n](children)` — normally `LocalizedLink` with a route the caller built | React text nodes |

A link's address comes only from the `links` argument the calling code supplies — never from the
message. Plain `t()` on a key whose default has tags returns `renderPlain` and, in development, warns
once per key. No surface uses `dangerouslySetInnerHTML` or an HTML string for a translation.
