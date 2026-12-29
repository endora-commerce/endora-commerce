---
"@endora-commerce/admin-kit": minor
"@endora-commerce/mod-credit-limits": patch
"@endora-commerce/mod-organizations": patch
---

A folded `EditorSection` also opens on content carrying `data-section-attention` (exported as `SECTION_ATTENTION_ATTRIBUTE`), for a state to see on arrival that should not interrupt a screen reader the way `role="alert"` would. It opens when attention begins, not on every later change, so an operator who folds it again while the warning is still there keeps it folded. The README's *Folding sections* states the contract.

The credit-limit summary marks its overdrawn line that way, so a folded Commerce section opens on a customer over its limit. The organization page opens the restrictions section when their write is refused without a field error.
