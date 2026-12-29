---
'@endora-commerce/mod-returns': minor
---

A consumer who confirms their withdrawal again with the same submission id, for example after losing the answer, gets their statement back even beyond the limit of 10 confirmations an hour (#905). A repetition sends no e-mail, so the limit has nothing to protect there. Only the signed-in account's own submission for the same order with the same content is let through; another account's id, another order or other content is counted as before, so the limit says nothing about anybody else's submissions.
