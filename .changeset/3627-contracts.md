---
"@endora-commerce/contracts": minor
---

**Breaking.** `history` is now a reserved id of the `customer.detail.tabs` zone, because the customer page has a **History** tab of its own (#3627). A tab your module contributes there under that id is no longer drawn: choose another id for it. Also new: `CustomerAccountValueChangeReadPort` with its record types.
