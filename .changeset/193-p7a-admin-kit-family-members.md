---
'@endora-commerce/admin-kit': minor
---

**`declaredFamilyMembers` and `effectiveTextOf`** (`specs/193-admin-form-extensions/` WP-P7a, D-300.85, D-300.86). Additive only.

- `declaredFamilyMembers({ effective, family, live })` orders a family's live members with the contracts' `applyFieldMoves`, one move per served member `position`. It answers the ordered `keys`, the served `entries` of live members, and `unresolved`: every member key a served entry names, as target or anchor, that is not live. With no effective form, or no member of the family served, it answers `live` unchanged.
- `effectiveTextOf(text, t, language)` resolves an effective label, help or placeholder in the reader's language: a code key through `t`, operator text in that language only. `DeclaredForm` uses it.
