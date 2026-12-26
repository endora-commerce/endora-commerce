---
'@endora-commerce/contracts': minor
---

New `taxIdProblem`, `polishTaxIdChecksumValid` and `sameTaxId`: the check of a Polish tax ID's last digit, shared by the backend and the forms. New error codes `ORGANIZATION_TAX_ID_INVALID` and `ORDER_BILLING_TAX_ID_INVALID` (422, `details: { field, problem: 'tax_id_checksum' }`).
