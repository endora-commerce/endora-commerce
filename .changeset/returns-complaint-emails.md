---
'@endora-commerce/mod-returns': patch
---

The e-mails about an accepted or declined complaint call it a complaint, in English and Polish; they called it a return. The subject of the accepted e-mail gives the RMA number once ("Your complaint RMA-62 was approved"), where it said "RMA RMA-62". The templates `return_authorized` and `return_rejected` take two new variables, `isReturn` and `isComplaint` ("yes" or empty). A text an operator saved for these e-mails is not changed: add the variables to it to tell the two apart.
