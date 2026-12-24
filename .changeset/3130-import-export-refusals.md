---
"@endora-commerce/mod-import-export": minor
---

An import file refused as a whole is explained in the operator's language: an empty file, missing or unknown columns, too many rows, and the `verified` column of a reviews file. The `details` of the refusal carry a `code` (`empty_file`, `missing_column`, `unknown_column`, `too_many_rows`, `verified_not_accepted`), and a file that lacks several required columns names all of them at once. `/import-export#<entity>` opens the import centre at that entity's card (#3130).
