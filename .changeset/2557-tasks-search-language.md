---
"@endora-commerce/mod-tasks": patch
---

The Admin UI's global search names a task's status in the reader's language for every language enabled on the Languages screen, not only English and Polish. A status or priority name follows the order used for other operator-entered names: the reader's language, then a name stored for the same primary language (`de-DE` for `de`, or `de` for `de-DE`), then the status's default name, then its English name, and the status code only when none of them is set. A language that is not enabled reads English.
