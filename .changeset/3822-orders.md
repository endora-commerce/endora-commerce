---
'@endora-commerce/mod-orders': patch
---

The order confirmation writes its amounts as the shop does in the e-mail's language: `246,00 zł` in Polish, `PLN 246.00` in English (#3822). The Polish refusal of a credit limit in another currency uses the name the shop uses, *Limit kredytowy*.
