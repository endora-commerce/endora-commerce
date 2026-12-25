---
'@endora-commerce/page-builder-admin': patch
'@endora-commerce/email-components': patch
'@endora-commerce/cms-components': patch
---

The e-mail editor no longer asks for a column layout for a row that is already in the e-mail when it is opened, when its language is switched, or at the first edit after either; a row the operator adds still opens the picker, and opening an e-mail still leaves it without unsaved changes. An action the editor refuses right after the e-mail has loaded is judged against the loaded e-mail, which stays as it was. Choosing a column layout with fewer columns than a row has, in the e-mail editor and in the page builder, keeps the blocks of the columns that go in the last remaining column, in order, instead of dropping them.
