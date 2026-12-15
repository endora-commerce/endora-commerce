---
"@endora-commerce/mod-api-keys": patch
---

Issuing and revoking an API key run as Commands: `POST /api/v1/admin/api-keys` as `api_key.create` and `DELETE /api/v1/admin/api-keys/:id` as `api_key.revoke`. The write and its one audit-log entry commit together, and the entry names the operator the Command Bus resolves from the request. The action names, the object and the recorded state are unchanged, and the bearer token, its hash and its last four characters are still never recorded. A refused issue (a scope the operator's role does not hold, a binding or expiry the rules refuse) or a revoke of an unknown key writes and records nothing, as before. Authenticating with a key does not run a Command; it still only stamps when the key was last used. `ApiKeyService` takes the Command Bus as its third constructor argument, in place of the optional audit writer, and `integrationsModule` takes a `commandBus` option.
