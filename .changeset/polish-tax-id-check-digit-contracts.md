---
'@endora-commerce/contracts': minor
---

New `taxIdProblem`, `polishTaxIdChecksumValid` and `sameTaxId`: the check of a Polish tax ID's last digit, shared by the backend and the forms; spaces, hyphens, dots, case and a `PL` prefix do not count. New error codes `ORGANIZATION_TAX_ID_INVALID`, `ORDER_BILLING_TAX_ID_INVALID` and `RELATED_PAYER_TAX_ID_INVALID` (422, `details: { field, problem: 'tax_id_checksum' }`).
