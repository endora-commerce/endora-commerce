---
"@endora-commerce/mod-settings": minor
---

`settings reencrypt-secrets` also re-encrypts the values other modules register with it, and prints a report for each. It exits `1` and names the values it left when their module is switched off (#3020).
