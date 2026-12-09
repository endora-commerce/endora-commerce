---
"@endora-commerce/platform": patch
---

Sealing the command-middleware registry now applies the manifest rules to every composed module's `commandMiddleware` declarations, however the manifest was built: the declaration schema (kebab-case id, phase, action-filter grammar, positive `timeoutMs`, no unknown key) and `assertCommandMiddlewareRules` (one id per module, `timeoutMs` at most the phase maximum, no duplicate or covered filter entry). A manifest written as a plain object rather than with `defineModuleManifest` is refused at composition with a message naming the module and the middleware. See the 0.115.0 upgrade notes.
