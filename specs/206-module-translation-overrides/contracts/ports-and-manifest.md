# Contract: ports, events, manifest field and key renames

## `AdminI18nTranslatePort` (WP-2) — additive

```ts
translate(
  moduleId: string,
  key: string,
  language: string,                       // widened: a TranslationLanguage (was SupportedLanguage)
  params?: Record<string, string | number>,
  options?: { readonly channel?: string | null },   // new; sales channel id, null = instance
): Promise<string>;
translatePlural(moduleId, baseKey, count, language, params?, options?): Promise<string>; // new
translateRich(moduleId, key, language, params?, options?): Promise<MessageNodes>;       // new
```

- `options.channel` absent → the ambient request scope decides (`research.md` § R16): the resolved
  channel when the request is not on `/api/v1/admin/*` and its actor is not an administrator; else
  instance scope. `null` forces instance scope.
- Widening `language` from the `en`|`pl` union to `string` is compatible for callers (`call`
  direction: old arguments still accepted).

## Platform: request language (WP-2)

`normalise(tag)` in `packages/platform/src/kernel/i18n/request-language.ts` returns a
`TranslationLanguage` from the **enabled** set (supplied synchronously by a provider `_i18n`
registers), else `null`. D-135's other half stands: a channel's `languages[]` is never a bound.

## Events

| Name | Kind | Payload | Emitted by | Consumers |
| --- | --- | --- | --- | --- |
| `b2b:_i18n:translations-changed` | Redis channel | `{ surface, namespace, language, salesChannelId \| null, revision }` | `_i18n` after an override Command commits | every `_i18n` process |
| `i18n.translations.changed` | EventBus (in-process) | `{ surface, language, scope: 'instance' \| 'channel' }` | `_i18n`, in each process, on the Redis message and after a reconcile | `admin_actions` (palette cache; ignores `scope: 'channel'`), any derived cache |
| `languages.changed` | existing | — | `languages` | `_i18n` (translation-language set) |

## Manifest (WP-1 schema, WP-2 loader)

`i18n: { bundlesDir: string = 'i18n', overridesDir?: string }` in
`packages/contracts/src/modules.ts` — additive. `assertActivationRules`-style composition check:
a manifest declaring `overridesDir` that was not discovered as an overlay is refused
(`I18N_OVERRIDES_NOT_OFFERED`, named after the decoration refusal).

## Key renames (WP-9)

`<bundlesDir>/renames.json` — `{ "old.key": "new.key" }`, optional, any module. On reconcile, an
override whose key is a rename source and whose target exists is moved (system actor, audited as
`i18n.translation_override.renamed`), then re-derived.

**As built (#2425).** Shape `TranslationKeyRenamesSchema` (a plural group by its base key; a
self-rename is refused). Read by `services/key-renames.ts` on every reconcile path — boot,
`i18n:reload` (`reloadAll`) and `module:install` — before the status derivation; the language
bundle loader ignores the file. A chain is followed to its end; a cycle, a parse failure or an
invalid shape refuses the module's file (logged, nothing moved). An override stays where it is when
the target is not in the module's English bundle (`target_missing`) or an override of the target
already exists at the same language and scope (`target_taken`); the derivation then lists it
`orphaned`. Each move is one Command, `revision + 1`, `updated_by` null, the audit entry's changed
fields including `key`.
