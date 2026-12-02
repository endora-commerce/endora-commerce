---
"@endora-commerce/contracts": patch
---

Two `@deprecated` tags are rewritten in the deprecation grammar the contract-surface check reads;
the deprecations themselves do not change:

- `CustomerAccountMemberWritePort.attachToOrganization` — `@deprecated since 0.114.0; use
  MembershipPort.detachToPersonal instead.` (the explanation moved into the doc text);
- `InvoicePdfPort.renderMinimal` — `@deprecated since 0.114.0; use InvoicePdfPort.renderInvoice
  instead.` It has had no route since issue #1341; call `renderInvoice` with an issued invoice id.
