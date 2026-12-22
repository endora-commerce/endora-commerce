---
'@endora-commerce/mod-admin-notifications': patch
---

`@endora-commerce/mod-admin-notifications`: the bell's cap (the newest 50 live entries per audience; older ones are archived) leaves out the entries of a module that is not present now. While a module is switched off, its bell entries are hidden; they no longer use up a person's cap and are no longer archived meanwhile, so they come back as they were when the module does. Once it is back they count again, and the next new entry for that person applies the cap as usual.
