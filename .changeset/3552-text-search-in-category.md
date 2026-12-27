---
"@endora-commerce/mod-catalog": patch
---

A text search inside a large category no longer takes a minute in PostgreSQL (#3552). It was slow whenever the search index did not answer: with the search engine down, with the Search module off, and always on `GET /api/v1/external/catalog/products`. The matching products of the category are now found first and the channel is joined to them after that. The filter counts beside such a search are found the same way. A search without a category is read as before. The products, their order, the counts and the page cursors stay as they were. No migration.

A product list with a `q`, in the default ordering or by name, now runs under the 5-second statement time limit a numbered page already has. One that reaches it answers `500 INTERNAL` instead of holding a database connection. An integration that walks pages sends the same request with the same `cursor` again after a pause; the list ends only with a `200` answer whose `pagination.cursor` is `null`. A text search combined with a price range or a price ordering is unchanged.
