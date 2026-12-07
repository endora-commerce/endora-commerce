---
"@endora-commerce/platform": minor
---

`buildServer` refuses to start when a route under `/api/v1/admin/` carries no admin guard: registering it throws `AdminRouteWithoutGuardError` (exported from `@endora-commerce/platform/http`), naming the method and the path. A route is guarded when a hook it declares in its own options — `onRequest`, `preValidation` or `preHandler` — is a marked admin guard; a route whose handler authenticates the request itself declares `config: { adminGuard: 'none' }`.

`@endora-commerce/platform/kernel` adds `markAdminGuard(guard)`, `isAdminGuard(value)`, and the forwarding factories `deferRequireAdmin(() => factory)` and `deferRequireAdminAny(() => factory)`. Replace a bare forwarding closure — `(p) => async (req, reply) => ctx.cradle().requireAdmin(p)(req, reply)` — with `deferRequireAdmin(() => ctx.cradle().requireAdmin)`; the closure is refused at registration.
