---
'@endora-commerce/mod-url-redirects': patch
'@endora-commerce/contracts': patch
---

An "Only if not found" redirect that waits because the storefront sends its address on to a page that exists now says so in the redirects list (issue #2896): its health is `behind_redirect_to_live_page`, "Waiting: this address leads to a page". Until now the list said *Waiting: a page lives here* also there, while the rule form told the two states apart. Nothing changes in which redirects are in force. A client that lists the health values by name gets one more.
