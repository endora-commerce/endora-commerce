---
'@endora-commerce/mod-customers': patch
---

The customers guide says that, with the Returns module on, the dialog that deletes a customer tells the operator when a refund is still owed to that customer: the bank account number given for it is kept until 30 days after it is paid out (issue #905). The note comes from the Returns module, through the zone `customer.delete.choices`; nothing in `customers` changed.
