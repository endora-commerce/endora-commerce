# Specification Quality Checklist: Sitemap index per sales channel, split by type

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-12-17
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] No implementation details (languages, frameworks, APIs)
- [x] Focused on user value and business needs
- [x] Written for non-technical stakeholders
- [x] All mandatory sections completed

## Requirement Completeness

- [x] No [NEEDS CLARIFICATION] markers remain
- [x] Requirements are testable and unambiguous
- [x] Success criteria are measurable
- [x] Success criteria are technology-agnostic (no implementation details)
- [x] All acceptance scenarios are defined
- [x] Edge cases are identified
- [x] Scope is clearly bounded
- [x] Dependencies and assumptions identified

## Feature Readiness

- [x] All functional requirements have clear acceptance criteria
- [x] User scenarios cover primary flows
- [x] Feature meets measurable outcomes defined in Success Criteria
- [x] No implementation detail leaks into specification

## Notes

- Addresses that are part of the observable contract are named in the spec on purpose: `/sitemap.xml`
  on the storefront host and `GET /api/v1/catalog/sitemap.xml` on the backend are the addresses
  search engines and integrations already know (FR-052, FR-053), so they are requirements, not
  implementation choices. The file addresses, storage and generation mechanism are left to the plan.
- The eight open choices OQ-1 – OQ-8 were ruled on 2026-12-17 (*Owner rulings*, made on the owner's
  behalf; breaking changes accepted now, while adoption is low), each with the alternatives considered;
  `tasks.md` keeps the `[OQ-n]` tags for traceability and no task is blocked.
- Requirements added with the rulings — FR-028 (spec 213's URL-source filters applied centrally to
  every source), FR-033 (a `lastmod` source and test per type), FR-073 / FR-074 (off-state warnings in
  the docs and the activation description, English and Polish), FR-081 / FR-082 (declared source
  registry, no hand-kept list) — each traces to a test task in `tasks.md` § *Traceability*.
- Validation passed on the first iteration; re-validated after the rulings (2026-12-17).
- Re-validated after the architecture review of PR #2696 (2026-12-17). No ruling was reopened. Added
  requirements FR-017 (2 048-character addresses), FR-029 (configured origin, host check), FR-046 –
  FR-049 (caches cannot mix builds; no lost rebuild request; unknown is not missing; no rewrite without
  a change), FR-075 (CMS off keeps the sitemap) and SC-009; rewrote FR-002, FR-025, FR-041, FR-042,
  FR-044, FR-053, FR-054, FR-060, FR-071, SC-007 and SC-008. Ruling OQ-7's outcome ("no sitemap
  advertised") is now answered "not found", because an empty index is schema-invalid — recorded as a
  note under the ruling, not a change to it. Each new or rewritten requirement traces to a test task
  in `tasks.md` § *Traceability* and § *Review index*.
- Re-validated after the owner rulings OQ-9 – OQ-12 and the restated OQ-7 (2026-12-17): added FR-064
  – FR-066 and US5 scenarios 6 – 8 (admin visibility of an unconfigured address, a host mismatch and a
  failed rebuild), each traced to tasks; OQ-7's ruling text now reads "404 plus no `Sitemap:` line".
- Re-validated after owner ruling OQ-13 (2026-12-17, from the scope of `specs/218-filter-landing-pages/`
  ruling OQ-2): added FR-018 and US2-11 (search pages never listed; no listed address carries a
  query), traced to T005, T050, T050a, T051, T058, T070. The owner confirmed the consequence the same
  day: `/search` is `noindex, follow` in every state, route-declared and not settings-driven.
- The spec still names no implementation: the freshness bounds cite the catalogue's 5-minute window
  check as a measured fact of the platform, and the events that carry each channel-wide change are in
  `research.md` R-4, not in the spec.
