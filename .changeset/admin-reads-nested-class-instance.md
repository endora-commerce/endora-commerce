---
'@endora-commerce/platform': patch
---

`schemaExtensionReads` (`createSchemaExtensionReads`) now refuses a side-table loader value that
nests a class instance other than a `Date` — a `Map`, a `Set` or a class of your own — with
`EntityExtensionLoaderOutputError`, naming the module, the host, the record id and the path to the
value. It used to send such a value as `{}` on the host's admin read (`?extensions=<moduleId>`),
silently dropping its contents. A nested `Date` is still sent as its ISO string. If your
`adminReads: true` loader answers a `Map` or a `Set` inside its value, convert it to a plain object
or an array in `load` (issue #2035).
