---
'@endora-commerce/mod-catalog': patch
---

A bulk edit of sales channels or categories no longer offers an undo. The undo reported every product as restored and left all of them on the channel or in the category. The operation's page now says that such an edit cannot be undone, for operations finished before the upgrade too. An operation of this kind that was already undone put back only its other fields, such as the status: check its products and, where needed, take them off with another bulk edit.
