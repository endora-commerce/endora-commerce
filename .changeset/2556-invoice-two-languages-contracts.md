---
'@endora-commerce/contracts': minor
---

`InvoiceDetail` names the languages the document was issued in (`primaryLanguage`, `secondaryLanguage`) and carries its texts in the second one (`secondaryPaymentMethod`, `secondaryCorrectionReason`, and `secondaryName` and `secondaryUnit` on a line). All are optional and `null` on a document in one language.
