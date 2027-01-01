---
"@endora-commerce/mod-inventory": patch
---

The low-stock e-mails go to the address set in the panel. *Low-stock alert recipient email* was never read, so only the environment variable `INVENTORY_LOW_STOCK_RECIPIENT` had an effect: with the address set in the panel alone, the alert for one product, the digest of a stock file, a synchronisation or a settlement, and the report on the stock of variants were sent to nobody.

- The value of the default sales channel counts, for every channel. While it is empty, the environment variable is used as before; when both are set, the panel's address is used.
- A shop that filled in this address starts to get low-stock e-mails after the upgrade, without doing anything.
- When the setting cannot be read, the environment variable is used and one warning is written to the log.
