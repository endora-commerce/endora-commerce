---
"@endora-commerce/mod-carts": patch
---

Reading a basket whose prices are cached finds each line's price directly instead of searching the cached prices once for every line, so a basket of 1,000 lines reads faster (issue #943). The prices it answers are unchanged.
