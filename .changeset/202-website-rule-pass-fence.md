---
"@endora-commerce/mod-product-visibility-rules": minor
---

`@endora-commerce/mod-product-visibility-rules` keeps website-rule membership passes exclusive past an idle-transaction timeout and a lost lock connection (`specs/202-product-visibility-rules/` FR-108). One migration adds `website_rule_pass_epochs`, one row seeded `(1, 0)`. The transaction holding the pass lock switches off its own `idle_in_transaction_session_timeout` (and `transaction_timeout` on PostgreSQL 17+) and shows in `pg_stat_activity` as `application_name = 'product_visibility_rules:website-rule-pass'`. Each pass bumps the epoch after taking the lock, and every membership batch reads it first: a pass whose lock lapsed mid-pass writes nothing more once a newer pass has taken over, logs a `warn` naming the job and both epochs, and is retried (an evaluation at the next poll, a snapshot apply or a reconcile after 15 s), so its work is not lost.

For operators: no server setting needs changing. A pooler or proxy that ends idle transactions on its own (for example PgBouncer's `idle_transaction_timeout`) and monitoring that kills long idle-in-transaction sessions should exempt that connection or allow the longest pass; if the holder is ended, correctness holds, but the pass's work is repeated. Use a pooler in session or transaction mode, not statement mode.

For implementers: `WebsiteRuleService.applyPreview(previewId, fence)`, `evaluateMarked(fence)` and `reconcileAll(fence)` take a required `WebsiteRulePassFence`, and `WebsiteRulePassLock.exclusive(work)` hands `work` that fence; `WebsiteRuleWork` follows. `WebsiteRulePassFencedError` is new.
