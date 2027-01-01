---
"@endora-commerce/contracts": minor
---

A text custom field can be marked as a web address (`specs/223-project-value-and-parties/`). All additions:

- `webAddressHref(value: unknown): string | null` — the one rule for what a web address is: the value itself when it is a whole `http` or `https` address of at most `WEB_ADDRESS_MAX` (2048) characters, with a host, no user name or password, no whitespace or backslash and no control, format, line separator or default-ignorable character (`\p{Cc}`, `\p{Cf}`, `\p{Zl}`, `\p{Zp}`, `\p{Default_Ignorable_Code_Point}` — bidirectional overrides, zero-width characters and variation selectors among them) anywhere in it; `null` for anything else, a value that is not a string included. A host outside ASCII is accepted. Use it before drawing any custom-field value as a link.
- `customFieldDefinitionSchema` gains `webAddress: boolean`, defaulting to `false` when an answer lacks it. `CustomFieldDefinitionDto` carries it as the optional `webAddress?: boolean`, so a definition built without it still compiles. `createCustomFieldDefinitionSchema` and `updateCustomFieldDefinitionSchema` accept it as optional; the update schema declares it without a default, so a patch that leaves it out leaves it alone.
- `CustomFieldDefinitionRecord` gains the optional `webAddress?: boolean`, always filled by `custom_fields`.
- `CUSTOM_FIELD_DEFINITION_ERROR_CODES` gains `web_address_unsupported` (the mark on a field that is not text, refused by the definition apply seam).

`httpUrlSchema` is unchanged: it now shares its address pattern with `webAddressHref`.
