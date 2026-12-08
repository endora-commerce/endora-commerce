---
'@endora-commerce/mod-document-templates': minor
---

**A document template naming an image by web address is refused when it is saved.** A block of the template's palette whose `src` prop is a web address other than the assets library's own file address answers `422 DOCUMENT_TEMPLATE_INVALID` with `details.code` `image_not_from_library`, `details.path` `content.<n>.props.src` and `details.blockName`, translated in English and Polish. An empty `src`, a library file address and an inline `data:image/…` are accepted. The renderer already fetched nothing from the network; this tells the operator while they can still pick the image from the library.
