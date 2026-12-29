---
"@endora-commerce/mod-transactional-emails": patch
---

The e-mail editor shows the text of the chosen language and sales channel (#3829). After a change of either, the canvas kept the text shown before, and a save stored it under the new choice. The canvas now shows that it loads until the text is there, and until then nothing can be edited, saved, reset or previewed. A save goes to the language and channel the text was read for. When reading fails, the reason is shown with **Retry**.
