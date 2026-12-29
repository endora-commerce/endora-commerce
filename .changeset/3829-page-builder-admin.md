---
"@endora-commerce/page-builder-admin": minor
---

`CanvasPlaceholder` stands in a canvas's place until its content has been read (#3829): it says that the content loads, or offers **Retry** after a failed read. Give it what `useEditorRead` from `@endora-commerce/admin-kit/lib` returns: `<CanvasPlaceholder read={read} />`.
