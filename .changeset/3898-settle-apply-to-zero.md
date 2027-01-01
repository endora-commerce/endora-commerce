---
"@endora-commerce/mod-inventory": patch
---

Applying a stock settlement takes off every piece a row holds (#3898). A batch counted the pieces it had already taken twice, so it stopped at about half of what the row held: the rest of the lines kept their reservation and read *Changed since the preview*, although nothing had changed. No piece was ever taken twice.
