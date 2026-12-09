---
"@endora-commerce/platform": minor
---

`TenantScopeMode`, and the two new aliases `TenantActorKind` (the type of `TenantContext['actor']['kind']`)
and `CommandActorKind` (the type of `CommandActor['kind']`, which a hook reads as `ctx.actor.kind`), are
marked `@extensible`. Their members are unchanged. A later release adds a member to each for a request
that identifies nobody (`specs/203-request-scope-anonymous/`), so a consumer that switches over one of
them should keep a default branch now:

- `TenantScopeMode` — *unknown values: treat it as a scope that reaches no organization.*
- `TenantActorKind`, `CommandActorKind` — *unknown values: treat it as an unidentified caller that holds
  no permission.*

Do not map an unknown value onto `system`: that grants it everything.
