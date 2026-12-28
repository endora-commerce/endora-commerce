---
"@endora-commerce/mod-customer-accounts": minor
---

The first name, the last name and the custom fields a change replaced are kept in the new table `customer_account_value_changes`, written in the transaction of the change, and served by the new `customerAccountValueChangeReadPort` (#3627). The platform audit log goes on holding no values; its entry gains `valueChangeId`. The e-mail address is not kept. The rows are deleted when the account is anonymised. A migration creates the table, empty.
