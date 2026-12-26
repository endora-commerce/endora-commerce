---
'@endora-commerce/contracts': minor
'@endora-commerce/platform': minor
'@endora-commerce/demo-composition': minor
'@endora-commerce/mod-returns': minor
---

`demo reset` removes the files of the demo organization's return-case attachments and unclaimed uploads from object storage, after its transaction has committed. The report says how many files were removed and names each one it could not remove, with the reason. A demo composition may return `storedFiles` in its result, naming the module and the port that remove them; `@endora-commerce/mod-returns` publishes `returnStoredFilePort` for this.
