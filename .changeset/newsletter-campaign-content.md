---
"@endora-commerce/mod-newsletter": minor
---

A campaign and an automation step hold the reusable e-mail blocks embedded in them with *Insert block*, in the preview and in what is sent; until now an embedded block was left out. An e-mail whose content holds no unsubscribe link gets a line with one at its end, in Polish for a Polish campaign or automation and in English otherwise. `RenderInput` gains the optional `language`.
