---
"@endora-commerce/mod-orders": patch
---

The screen that settles the stock of orders sent before the 0.118.0 upgrade says what it did with the lines it left alone (#3898).

- On a finished settlement, the *Listed* tab shows the lines nobody confirmed. It counted them and showed none. The tab is read again when the apply ends.
- Such a line, and a line left to the ERP, now reads *Left as it was*. It read *No longer open*, although it may still hold its pieces.
- The result says when low stock was checked, and that an e-mail is sent only when a product fell to its threshold. It said the e-mail was sent even when none was due.
- On a phone, the button that frees the selected lines no longer runs off the screen.
