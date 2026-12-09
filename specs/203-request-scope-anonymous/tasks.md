# Tasks: Tenant scoping for unauthenticated requests

The plan and its stages are [`spec.md`](spec.md); the decisions are
[`decision-record.md`](decision-record.md). Stage A is this branch; the rest is listed so the track
has one place that says what is open.

## Stage A — instrumentation, no behaviour change

- [x] A1 Failing tests first: the log line (`packages/platform/src/tenancy/unscoped-request-access.test.ts`),
  the D-302 markers (`backend/test/unit/tenancy/actor-kind-extensible.test.ts`), the harness mapping
  and strict switch (`backend/test/contract/kernel/anonymous-request-scope.test.ts`)
- [x] A2 Extract `TenantActorKind` and `CommandActorKind`; mark them and `TenantScopeMode`
  `@extensible` (FR-A1); changeset
- [x] A3 Mark a request's context at the scope hook; report from the org and customer filters, the
  derived-scope helpers and the org write guard (FR-A2)
- [x] A4 Harness runs `tenantContextMappingFor`; `TEST_ANONYMOUS_SCOPE=strict` (FR-A3); the
  composition barrel carries `tenantContextMappingFor` in place of `adminScopeOrUnresolved`
- [x] A5 Pin the routes reachable without authentication (FR-A4)
- [x] A6 Trace Q2 and Q3 (`spec.md`)
- [x] A7 Record D-304 and the revision of spec 181 R-1
- [x] A8 `test/contract` in full and the guest-flow integration files with the switch off; a
  strict-mode sample over the guest-flow files (`spec.md`, *Strict-mode sample*)
- [x] A9 0.115.0 upgrade note (EN, PL): the new log line

## Soak

- [ ] S1 One release in service with the log line; collect the lines
- [ ] S2 Run the backend suite with `TEST_ANONYMOUS_SCOPE=strict` and keep the failure list

## B — opt-ins, one per module group, each proved under the strict switch

- [ ] B0 Implement D-304's `{ rows: 'unowned' }` option and put it in the hatch's line
- [ ] B1 Identity · [ ] B2 Guest artefacts · [ ] B3 Guest returns (181 R-1 revised) ·
  [ ] B4 Newsletter · [ ] B5 Small writers · [ ] B6 Asset visibility · [ ] B7 Subscribers
- [ ] B8 Send the owner of `specs/193-admin-form-extensions/` the list of forms-permission and
  extension-read changes C makes

## C — the flip

- [ ] C1 `anonymous` mode and actor kind; match-nothing predicates; the actor checks; comments,
  docs (EN, PL), changeset with an upgrade note for overlays
