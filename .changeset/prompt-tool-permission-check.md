---
"@endora-commerce/cli": minor
---

`@endora-commerce/cli/rules/action-route-permissions.js` adds `findPromptTools`, `comparePromptTools` and `analysePromptTools`: a prompt-assistant tool's `requiredPermission` must be sufficient for a route of the tool's own module of the same kind — a GET for a resolver, a write verb for a mutation. Findings are `prompt-tool-mismatched`, `prompt-tool-unreadable` and `prompt-tool-unresolvable`.
