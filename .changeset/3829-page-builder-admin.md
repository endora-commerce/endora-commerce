---
"@endora-commerce/page-builder-admin": minor
---

`useEditorRead(missing, read, apply)` and `CanvasPlaceholder` for a screen that reads what its canvas shows (#3829). `missing` names what still has to be read, for example the record with its language, and is `null` once the screen holds it. The hook applies only the answer of the last choice and returns `state` (`loading`, `ready`, `failed`), `error` and `retry`. Draw the canvas, and let the operator save, only when `state` is `ready`; draw `<CanvasPlaceholder read={read} />` until then.
