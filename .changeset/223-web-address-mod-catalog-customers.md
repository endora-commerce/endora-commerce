---
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-customers": patch
---

The category editor and the customer detail hand the admin kit's custom-field panel the stored values beside the draft (`storedValues`), so the link of a field marked as a web address follows the saved address, not the text being typed, and moves after a save (`specs/223-project-value-and-parties/`).
