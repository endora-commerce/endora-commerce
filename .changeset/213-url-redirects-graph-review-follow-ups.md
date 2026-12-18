---
'@endora-commerce/mod-url-redirects': patch
'@endora-commerce/contracts': patch
---

Redirect rules: fixes from the review of the rule core.

- **A loop a change would put in force is refused.** If moving a rule's old address, switching a rule off or deleting it would hand an address to another rule that closes a loop, the change is refused with `409 URL_REDIRECT_LOOP`. The check walks both the rules that sent visitors to the old address and the old address itself, so a loop through a pattern rule's `$1` target or through a keep-the-rest prefix is found too. This applies to `PATCH`, bulk disable, bulk delete and `DELETE`. `details.ruleIds` and `details.sources` name every rule of the loop, and the sentence lists their old addresses. Deleting or switching off the loop's own rules in the same bulk action clears it.
- **A keep-the-rest prefix followed by an exact or pattern rule is refused** as `409 URL_REDIRECT_CHAIN` with `details.unflattenable: 'keep_remainder'` (and `details.code: 'keep_remainder'`, which selects its own sentence), even with `flattenChains: true`. Its bare old address would take two redirects, and flattening would break every longer address. Nothing is reported when a more specific rule answers the bare address.
- **A change that leaves a keep-the-rest prefix into an exact or pattern rule is warned about.** Moving, switching off or deleting a rule can hand a keep-the-rest prefix's bare old address, or its target, to a rule that is not a prefix. That chain is refused on a save, but a removal is refused only for a loop, so `POST /rules/validate` reports the new warning `KEEP_REMAINDER_CHAIN_LEFT` with `details.ruleId` and `details.chain` instead. `@endora-commerce/contracts` adds the code to `URL_REDIRECT_WARNING_CODES`.
- **Turning `url_redirects.case_sensitive` off** now takes the rules' lock inside the settings write, so it can no longer race a redirect saved with a case variant. A redirect save holding that lock reads `case_sensitive` on its own transaction, past the settings cache, so it sees a value committed a moment earlier even before the cache has dropped the old one.
