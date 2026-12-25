---
"@endora-commerce/mod-import-export": minor
---

An import file refused as a whole is explained in the operator's language: an empty file, missing, unknown or repeated columns, too many rows, and the `verified` column of a reviews file. The `details` of the refusal carry a `code` (`empty_file`, `missing_column`, `unknown_column`, `duplicate_column`, `too_many_rows`, `verified_not_accepted`), and a file that lacks several required columns names all of them at once. A file that names a column twice is refused with `400 VALIDATION_FAILED`; for every entity but SEO metadata it used to end in a server error. `/import-export#<entity>` opens the import centre at that entity's card (#3130).
