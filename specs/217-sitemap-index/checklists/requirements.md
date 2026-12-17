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
