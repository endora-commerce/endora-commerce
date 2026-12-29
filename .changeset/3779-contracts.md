---
"@endora-commerce/contracts": minor
---

An e-mail's detail (`TransactionalEmailDetail`) now says which language its text is in, and which languages have text (#3779). `effective.language` (on `ResolvedEmailContent`, so also in the answer to saving or resetting an e-mail's content) is the language of the returned text. It differs from `scope.language` when the asked language has no text and the text a send falls back to was returned instead. `contentLanguages` lists the languages the e-mail has text in at the scope asked for. Both fields are new; nothing was removed or renamed.
