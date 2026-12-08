# Specification Quality Checklist: Universal record-tab extensions

**Purpose**: Validate specification completeness and quality before proceeding to implementation
**Created**: 2026-12-04
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] CHK001 User stories describe operator- and integrator-visible behaviour; mechanism detail is in `contracts/`
- [x] CHK002 Owner direction of 2026-12-04 (layering, prior art) reflected: two layers, `research.md` R0 and § *Prior art*
- [x] CHK003 English only

## Requirement Completeness

- [x] CHK004 Every tabbed screen inventoried with tab model, address, scope, save model, gates and an adoption decision
- [x] CHK005 Every FR is testable and traced in `plan.md` § *Requirement → test*
- [x] CHK006 Off-state (XVII), permission and `?tab=` fallback specified (US2, FR-011, FR-014)
- [x] CHK007 One Save participation, scopes, field rules, permissions and the Command Bus write path specified as opt-in layer 2
- [x] CHK008 Migration of `opportunity.detail.tabs` specified (US3, FR-021)
- [x] CHK009 Static checks, docs (EN and PL) and contract-surface implications specified
- [x] CHK010 Owner questions OQ-1 to OQ-7 ruled (owner, 2026-12-04; spec § *Resolved questions*)

## Feature Readiness

- [x] CHK011 No new dependency, entity, migration, permission, setting or palette action
- [x] CHK012 Work packages sized to one issue / merge request each (`tasks.md`)
- [x] CHK013 The commercial modules' checkout checked for consumers (none affected)
