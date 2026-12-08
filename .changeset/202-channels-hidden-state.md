---
"@endora-commerce/mod-product-visibility-rules": patch
---

`@endora-commerce/mod-product-visibility-rules` (`specs/202-product-visibility-rules/`): the product visibility screens no longer report an error to an administrator whose role may not read sales channels (no `sales_channels:read`). Both screens say once that channel names are hidden; a governed channel reads "Sales channel 1 (name hidden)" on the website rules screen and a designation's channel "Sales channel (name hidden)" on the configuration screen, never its id; the attach and designation dialogs offer no choice among hidden names and say why, and a price book on exactly one channel is designated on that channel. Any other failure to load the channels still shows "Sales channels could not be loaded." In the rule editor the price threshold takes the rest of the row next to a narrow currency field, so its longer option is no longer clipped.
