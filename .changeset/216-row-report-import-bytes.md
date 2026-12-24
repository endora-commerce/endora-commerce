---
'@endora-commerce/mod-import-export': patch
---

The URL redirects and filter landing pages imports in the admin send the chosen file as it is, with `Content-Type: text/csv`, for the check and for the apply, as the other import screens do. A file that is not UTF-8 is refused before anything is checked, and the screen names its row and asks to save the file as "CSV UTF-8". Until now these two screens read the file as text first, so such a file was checked and applied with its letters replaced.
