---
'@endora-commerce/mod-url-redirects': patch
'@endora-commerce/mod-megamenu': patch
---

A categories import no longer does the same work once per new category in *URL redirects* and in the menus. Both modules collect what the import changed: *URL redirects* asks once for the channels' redirect maps to be compiled and once for moved addresses to be checked, and the cached menus are dropped once. The import answers sooner; what the shop shows afterwards is the same.
