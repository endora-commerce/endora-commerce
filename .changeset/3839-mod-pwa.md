---
"@endora-commerce/mod-pwa": patch
---

The PWA settings are shown, and can be saved, only once those of the chosen sales channel have been read (#3839). They are locked while they are read again after a save, and a failed read offers *Retry*. Uploading an icon or generating the push keys no longer drops what was typed and not saved.
