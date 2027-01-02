---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-inventory': minor
'@endora-commerce/mod-customers': minor
'@endora-commerce/mod-organizations': minor
---

The API description lists what the stock lists, the stock file import, the customer lists, the order lists of a
customer and a customer's own address list accept (issue #3744). Each of these requests now has a schema in
`@endora-commerce/contracts`.

A request accepted until now is still accepted, with the same answer. A query value that made one of these lists fail
with `500 INTERNAL` is now refused with `400 VALIDATION_FAILED`: an id that is no id, a page or a page size that is no
number in the stock lists, a page past the largest safe integer, a repeated search text. So is a stock file whose
`csv` is not text. The warehouse list and the list of back-in-stock requests answer `page: 0` to a page that is no
number, where they answered `page: null`.
