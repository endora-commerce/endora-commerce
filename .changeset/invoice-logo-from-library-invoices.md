---
'@endora-commerce/mod-invoices': minor
---

**The invoice Logo block takes an image from the assets library and nothing else.** A logo given as a web address is no longer downloaded when an invoice PDF is produced, and the PDF renderer is never handed a web address to fetch either: the block prints no logo until the image is picked from the library. The editor's logo block offers the library picker only (the *Image source* and *Image URL* fields are gone, and a stored web address is cleared when the template is opened), the block's field description no longer lists `imageSource` and `src`, and the generic invoice template seeds `imageSource: 'library'`. No migration imports stored addresses — that would be the same download, once more, at upgrade time; operators re-pick the logo (0.115.0 upgrade notes).
