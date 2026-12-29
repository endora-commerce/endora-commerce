---
"@endora-commerce/admin-kit": minor
---

`useScopeRead(scope, read, apply)` in `./lib`, for a settings form that belongs to a chosen sales channel, language or tab and is read again after a write (#3839). `scope` names the choice. Show the form only while `state` is `ready`, and let the operator edit it while it is `current`; `reload` reads the scope again, and `retry` after a failure. `useEditorRead` now gives an API error's own message, without its code.
