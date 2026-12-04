# Implementation Plan: Universal record-tab extensions

**Branch**: `spec/197-record-tab-extensions` | **Date**: 2026-12-04 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `specs/197-universal-record-tabs/spec.md`; issue #2240.

## Summary

Generalise spec 183's record-tab zone into the one mechanism for module-contributed tabs on every
tabbed record screen, in two layers. **Layer 1** (base, every host): a contributed tab is an
arbitrary panel with a label, count, presence, read permission, order and `?tab=` address, saving
its own data through its own Command. A host declaration in contracts carries the host's reserved
ids and default tab, so the checks can see collisions. Each host adopts in one small merge request.
**Layer 2** (opt-in per contribution): 2a joins the host's one Save through spec 180's save session,
with the tab id recorded on the participant for **Show**, an unsaved marker and a remount on
reload; 2b declares scopes on the product editor and anchors spec 193 slot fields to a tab. Layer 2
builds no new rule engine, permission model or write path. Prior art (Magento 2, Medusa.js v2,
Sylius) is compared in `research.md`.

## Technical Context

**Language/Version**: TypeScript 5.x strict; React 19 (admin); Node.js ≥ 22.17 (checks)
**Primary Dependencies**: existing only — Zod (contracts), React and react-router-dom 7 (admin-kit,
module admin layers). No new dependency.
**Storage**: none. No entity, table, migration, setting or cache.
**Testing**: Vitest — contracts unit tests and type tests, admin-kit unit tests (`packages/admin-kit`),
host screen tests in each module's `src/admin/**/*.test.tsx`, `backend/scripts` check red proofs,
`backend/test/unit/_i18n/registered-bundles-shape.test.ts`.
**Target Platform**: the admin SPA (`admin/` composing `@endora-commerce/admin-shell` and module
admin layers).
**Project Type**: monorepo packages (`packages/contracts`, `packages/admin-kit`,
`packages/modules/*`, `backend/scripts`, `packages/cli`).
**Performance Goals**: a tab nobody may see costs zero requests and zero chunks (183 FR-013); the
strip renders before any contributed chunk loads.
**Constraints**: additive contract changes only; each layer-1 host adoption changes no kit file.
**Scale/Scope**: 8 record screens (R1 to R8), 7 new zone members, 0 production contributors.

## Constitution Check

*Gate before Phase 0 and re-checked after Phase 1.*

| Principle | Verdict | How |
| --- | --- | --- |
| I. Modular architecture (NN) | Pass | Hosts name no contributor (`foreign-module-id`); contributors write through their own Commands or their own slot hooks; host declarations are data in contracts. |
| II. API-first | Pass | Every shape (host declaration, `scopes`, anchor variant, zone props) is defined in `packages/contracts` first; all additive. No HTTP shape changes. |
| III. TDD (NN) | Pass | Each FR maps to a failing test first (§ *Requirement → test*); each host adoption ships a test-only contributor test. |
| IV. YAGNI, minimal dependencies | Pass | No dependency. Layer 2 is opt-in per contribution (all layers ruled into 0.115.0, OQ-1 = C); no production contributor is added. |
| VI. Naming (NN) | Pass | Zone names `<host>.<screen>.tabs`; check findings in kebab case like their siblings. |
| VIII. English only (NN) | Pass | All artefacts in English; Polish only as shipped translations. |
| IX. UI reuse | Pass | `RecordTabs`, `TabItem.unsaved`, `ImmediateBadge`, the save-session components and the declared-form kit are reused; one new kit component (`ContributedTabFields`, 2b) wraps existing slot rendering. |
| XI. Multi-tenant isolation (NN) | Pass | No new data; contributors' own reads stay under their tenant guards. |
| XII. Channel scoping (NN) | Pass | No channel-scoped read is added; the editor scope is passed to panels as data. |
| XIII. Command Bus auditing (NN) | Pass | Layer 1 and 2a writes go through the contributor's Command; 2b slot values through the host's Command and its audit entry. |
| XIV. Entity-agnostic extensibility | Pass | No bespoke column; host-record facts use 193 slots in the contributor's storage. |
| XV. Untouched core, overlay | Pass | The point of the feature: an overlay module adds a tab without editing the host. Core forms change only through declared anchors (*Core forms*). |
| XVI. Palette | Pass, nothing to add | A record tab is part of a detail screen, never a palette destination (`module-admin-surfaces.md` item 7). |
| XVII. Toggleable modules (NN) | Pass | Presence on both axes is decided before render; `?tab=` falls back; a dirty participant of a module switched off is dropped with a notice; each host test covers off on both axes. |

**Verdict: PASS**, no violation, nothing in Complexity Tracking.

## Project Structure

### Documentation (this feature)

```text
specs/197-universal-record-tabs/
├── spec.md
├── plan.md
├── research.md                       # R0 layers, Prior art, R1–R18
├── data-model.md
├── contracts/
│   ├── record-tab-hosts.md           # layer 1: RT7–RT15
│   └── record-tab-participation.md   # layer 2: P1–P4
├── checklists/requirements.md
└── tasks.md                          # work packages WP-1 … WP-15
```

### Source code touched

```text
packages/contracts/src/admin-contributions.ts        # members, props, RECORD_TAB_HOSTS, scopes, anchor
packages/admin-kit/src/zones/use-record-tab-zone.tsx # reserved ids from the declaration; 2a/2b options
packages/admin-kit/src/save-session/                 # 2a: tab on participants, tabOf
packages/admin-kit/src/components/declared-form/     # 2b: ContributedTabFields, tabOfKey
packages/modules/_i18n/i18n/{en,pl}.json            # 2a: core string recordTabs.unsaved
packages/modules/{catalog,orders,organizations,customers,crm,quote_requests,projects,tasks}/src/admin/pages/
backend/scripts/check-admin-zones.ts                 # RT15, P3 findings
packages/cli/src/lib/admin-forms.ts                  # P4 finding (check:admin-forms)
specs/conventions/module-admin-surfaces.md           # new § Record-tab hosts
docs/docs/architecture/admin-record-tabs.md (+ PL)   # new page
packages/modules/<host>/docs/*.md (+ PL under docs/i18n/pl/)  # one sentence per adopted host
```

**Structure decision**: extend the existing packages; no new module or package. Ownership: the
mechanism is `contracts` + `admin-kit`; each adoption is the host module's.

## Layering and release shape

All rulings: owner, 2026-12-04 (`spec.md` § *Resolved questions*).

| Layer | Work packages | In 0.115.0 |
| --- | --- | --- |
| 1 | WP-1 to WP-10 | yes; WP-7 to WP-9 may slip (OQ-2 = A) |
| 2a | WP-11, WP-12 | yes (OQ-1 = C) |
| 2b | WP-13, WP-14 | yes (OQ-1 = C) |
| surface | WP-15 | yes (OQ-7 = A) |

A host's layer-1 adoption never waits for layer 2. Layer 2 changes a host only by small additions
(props gain `saveSession`, the Show handler, `panelKey`, the scope notice), each in its own WP.

## Requirement → test

| FR | Test (fails before the change) |
| --- | --- |
| FR-001, FR-005 | contracts: no new contribution kind; `recordTabComponent` type tests unchanged |
| FR-002, FR-004, FR-024 | contracts type test (member ↔ declaration); kit test: declaration ids are reserved without the option; per-host test: own tab constants equal `reservedIds` |
| FR-003 | `check:admin-zones` enum read; review |
| FR-006, FR-006a, FR-025 | contracts schema test (namespaced pattern, plain id refused); kit test (wrong prefix not drawn); `check:admin-zones` red proofs for `record-tab-id-not-namespaced`, `record-tab-id-duplicate`, `computed-tab-id`, `record-tab-zone-wrong-renderer` |
| FR-006b | kit test for `canonicalIdOf`; crm test: `?tab=tasks` selects *Tasks* and is replaced by `?tab=tasks.tasks` with history length unchanged; red proof for `record-tab-legacy-id-conflict` |
| FR-007 | `tsc` at both ends; product host test with `match: { productType }` |
| FR-010, FR-011, FR-013, FR-014, FR-027 | each host's RT14 test |
| FR-012 | each host test: a contributed immediate write leaves the host's Save count at 0 |
| FR-015 | product create form test: no record-tab hook call |
| FR-016 | `check:admin-zones` `foreign-module-id` (existing) over each host |
| FR-020 | P-1 snapshot unedited; each host's existing tests unedited |
| FR-021 | crm's existing Opportunity tests and `tasks`' tab tests unedited |
| FR-026 | registered-bundles test red proof with a missing PL key |
| FR-028 | docs build; `check:language`; the agents-router test for the conventions section |
| FR-030 – FR-036 | kit save-session tests (tab recorded, `tabOf`, unsaved marker, remount); host P2.1 tests |
| FR-040, FR-041 | kit `availableAtScope` tests; product test at channel scope; check red proof |
| FR-050 – FR-053 | `ContributedTabFields` tests; organization host test with a tab-anchored slot and a field rule; `check:admin-forms` red proof for `unknown-anchor-tab` |

## Release intent and documentation

- Every WP that changes `packages/contracts`, `packages/admin-kit` or a module package carries a
  changeset (`specs/conventions/release-intent.md`); bodies name the added exports. No deprecation,
  no sanctioned break.
- The order and quote request detail screens gaining `?tab=` is operator-visible; the 0.115.0
  release notes say so.
- Docs (FR-028) follow `docs/docs/contributing/documentation-i18n.md`: the EN page and its PL
  translation in the same merge request.

## Risks

| Risk | Mitigation |
| --- | --- |
| Product editor regression (largest screen, strictest invariants) | adoption changes only the strip and the body switch; 193 P-1 to P-6 and the PIM admin-layer build (`scripts/check-paid-admin-layers.sh`) run in its MR |
| A saved `?tab=tasks` link stops working after the rename | `legacyIds` plus the host's `replace` rewrite, with a crm test (FR-006b) |
| An out-of-tree contributor with a plain id stops compiling | sanctioned break D-304: `breaking change` changeset (WP-1), 0.115.0 upgrade note EN and PL (WP-10), ledger row (WP-15) |
| A layer-1 panel stages anyway and loses data on tab switch | the docs and the conventions section say layer-1 writes are immediate; the participation layer is the only staging path |
| Two hosts' adoptions conflict in `admin-contributions.ts` | each adds one member, one props entry and one declaration entry at distinct lines; rebase is mechanical |

## Complexity Tracking

None. No principle is violated and no dependency is added.

## Handoff summary (for `endora-commerce-dev`)

- Start with WP-1 (contracts + kit + Opportunity migration + conventions section); everything
  depends on it.
- Then WP-2 (checks) and the host WPs in parallel, at most one host per agent; each host WP is
  self-contained and follows RT10's recipe.
- Layer 2 is in scope (OQ-1 = C). WP-12 needs WP-11 and the three session hosts' WPs merged; WP-13
  needs WP-3; WP-14 needs WP-3, WP-5, WP-6 and WP-12.
- WP-1 carries the OQ-6 = B id rename: `tasks.tasks` with `legacyIds: ['tasks']`, and `crm`'s
  rewrite of `?tab=tasks`, with its test.
- Never edit another module's migrations or generated files; run `composer:generate` only if an
  admin layer's export set changes (it should not).
