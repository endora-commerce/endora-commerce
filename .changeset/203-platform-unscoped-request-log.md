---
"@endora-commerce/platform": minor
---

A request that identifies nobody — no session, or an API key bound to no organization — still runs in
the unrestricted `system` tenant context, and every answer is unchanged. What is new is a log line
when such a request reads or writes a tenant-scoped entity without opening a widening of its own:
`{"level":"warn","msg":"tenancy.unscoped_anonymous_access","reason":"unauthenticated"|"unbound-api-key",
"route":"<METHOD> <route pattern>","entity":"<class>"|null,"site":"<where>"}` on stderr, at most once
per reason, route, entity and site per process. The route is the pattern, never the URL. Reads inside
`withSystemScope` are not reported. The lines are the list of places that will need an explicit
`withSystemScope` once such a request gets a scope that matches nothing (`specs/203-request-scope-anonymous/`).

`orgFilterCond` and `customerFilterCond` take an optional entity name, which the classification
decorators pass. `@endora-commerce/platform/composition` exports `tenantContextMappingFor`, the
actor-to-tenant-context mapping `composeApp` runs with, so a root composing through the test kit
scopes requests exactly as `composeApp` does; it no longer exports `adminScopeOrUnresolved`, whose
only consumer was a root that wrote its own mapping — call `tenantContextMappingFor(container)` instead.
