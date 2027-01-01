# Specification Quality Checklist: Product visibility rules

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-11-24
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] No implementation details (languages, frameworks, APIs)
- [x] Focused on user value and business needs
- [x] Written for non-technical stakeholders
- [x] All mandatory sections completed

## Requirement Completeness

- [x] No [NEEDS CLARIFICATION] markers remain — OQ-1 – OQ-12 answered 2026-11-24, RQ-1 – RQ-3
  answered 2026-11-25, plan-stage OQ-A – OQ-H, I-2 – I-4, Q-1 – Q-3 and analyze-stage H2, N1, N6, N7 and client N4 answered 2026-11-25 (see
  *Clarifications*); clarify exhausted
- [x] Requirements are testable and unambiguous
- [x] Success criteria are measurable
- [x] Success criteria are technology-agnostic (no implementation details)
- [x] All acceptance scenarios are defined
- [x] Edge cases are identified
- [x] Scope is clearly bounded
- [x] Dependencies and assumptions identified

## Feature Readiness

- [x] All functional requirements have clear acceptance criteria — scenarios for the 2026-11-24
  answers (US1 8–11, US2 7–9, US3 2–5, US4 3, 6–8) and the 2026-11-25 answers (US1 12–14 for
  FR-005 variants, FR-039 and the marker on order create; US2 10–11 for FR-001 / FR-007); the
  plan-stage answers (US1 15–20, US2 12–15, US4 9–11 for FR-025 – FR-026, FR-060 – FR-062,
  FR-076 – FR-077, FR-080 – FR-085, FR-090 – FR-093); the 2026-12-03 decisions D1 – D15 and
  P1 – P4 (US5 1–13 and SC-010 for FR-095 – FR-103; analyze round 6 clean)
- [x] User scenarios cover primary flows
- [ ] Feature meets measurable outcomes defined in Success Criteria — the plan exists now (`plan.md`). The success criteria are judged at product-owner acceptance, not at specification: `acceptance-checkpoint-2.md` and `acceptance-checkpoint-5.md` record SC-001 – SC-003 and SC-005 – SC-007, and the rest (SC-010 included) are still open. Tick this when the last acceptance records them all.
- [x] No implementation details leak into specification

## Notes

- The *Context* section names endpoints, files and permission codes on purpose: they are the
  verified facts (at `origin/master` `67351db04`) the requirements are written against, not a
  design. The requirements themselves state behaviour.
- FR-030 – FR-034 name the admin endpoints because the owner decision is stated in their terms
  ("every read that shares the product list endpoint") and a client-only filter must not satisfy it.
- Quote-request requirements (FR-040 – FR-043) are blocked on spec 192 merging. The plan gates the
  admin order checks (FR-037, FR-039; Phase 9a) and the purchase paths of FR-090 – FR-091 (Phase 9b)
  on it too; releasing the order checks earlier is an option the owner has not decided.
- Analyze of 2026-11-25 (`analysis.md`): spec findings H3 (marker texts pinned in FR-043), M6
  (zero-channel exception in FR-059 and *Edge Cases*), M8 (spec 192 facts refreshed), M9 (bulk
  operations in FR-033, aggregate counts in FR-031, not-cacheable header in FR-036 and SC-003,
  single overview warning in FR-086) and LOW 1 – 4 addressed; FR-079 states that the rules only
  narrow. H2 answered by the owner (A, 2026-11-25): only the channel status counts for FR-090 –
  FR-093; per-language statuses decide storefront visibility only (US4 scenarios 9, 10, 12).
- Analyze round 2 (2026-11-25): N1 (the channel status always counts for FR-090 / FR-091, US4-13),
  N6 (all writers store pending values; unrestricted read — FR-093), client N4 (`projects` added to
  FR-087; opportunity → order/quote goes through the refusing create paths), N7 (all former
  product-owner proposals owner-approved), L2 (spec 192 facts at `3c740f2c0`) recorded in spec.md.
  The Status line is left until analyze is clean (L8).
- OQ-9 (module ownership) is the architect's; OQ-8's "do not preclude a later manual override"
  is recorded as a plan constraint, not an FR.
- Public-repository check: no deployment, client, role or flag names; examples use neutral
  currencies "A" / "B" and "flag A".
