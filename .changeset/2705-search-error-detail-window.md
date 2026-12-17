---
"@endora-commerce/mod-search": patch
---

Describing an error for the search log costs the same however long its strings are: the URL scheme the pattern matches is at most 32 characters, and the string patterns read only the first 8 KB and the 1 KB after it before the string is cut. A 200,000-character message no longer takes most of a minute to log. What a log line holds is unchanged: the same values are redacted, a value straddling the cut is still matched, and `…[truncated N chars]` still counts the characters cut.
