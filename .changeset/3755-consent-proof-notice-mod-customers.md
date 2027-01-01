---
'@endora-commerce/mod-customers': minor
---

The confirmation of **Delete** on a customer's page says that a record of the customer's e-mail consents is
kept, for how many years counted from the end of the year, whether with the encrypted address, and that only
staff with access to consent proofs can see it (#3755). It takes both from
`GET /api/v1/admin/customers/:id/communication-consents`, which now also answers `proofKeeping` from
`customer_accounts`' `communicationConsentPort`, and says it only for a customer who gave any consent. The
fixed sentence about six more years is gone from `detail.confirm.delete.message`; a translation override of
that key keeps its own wording.

Polish: Potwierdzenie **Usuń** na stronie klienta mówi, że zapis jego zgód na e-maile jest przechowywany,
przez ile lat od końca roku, czy z zaszyfrowanym adresem i kto go widzi.
