---
'@endora-commerce/mod-import-export': patch
---

The stock import stores the good rows of a file and lists the bad ones; until now one bad row refused the whole file. It says which products count stock per variant from now on, and the stock export leaves out the quantities that do not count (#3558).
