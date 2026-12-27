---
'@endora-commerce/email-components': minor
---

The text part of an e-mail prints the address of every link in a rich-text block after its words (#3180). New exports: `linksAsWords`, and `strayDirectives`, which names what is written in double braces but is no directive (#3179). The address of a rich-text link or image with several parameters is no longer escaped twice.
