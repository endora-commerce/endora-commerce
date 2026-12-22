---
"@endora-commerce/mod-organizations": patch
---

*New organization* says what is missing or malformed in the operator's language instead of in the
browser's bubble: under the field for its own fields, and above the form, naming the field, for a
custom field. A tax ID is measured without spaces, dots and dashes, as the server reads it. A tax
ID that is already in use is answered in the operator's words, with a link to the organizations
list searched for that number; a refusal takes focus, so it is never off screen.
`/organizations?q=…` opens the organizations list already searched. The form keeps a form's width
on a wide screen, and its address fields stay in line when one of them shows a message. On the
organization's page the parent, order-confirmation e-mail and fulfilment-strategy fields and the
allowed payment, delivery and warehouse checklists no longer stretch over the whole card, and the
e-mails placeholder reads as an example.
