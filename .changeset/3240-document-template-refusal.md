---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-document-templates': minor
---

A document template refused for a number outside the values its field takes now says which field it is and which values it takes (#3240). The `422 DOCUMENT_TEMPLATE_INVALID` answer carries `details.code` `value_out_of_range` with `field`, `min` and `max`, beside `path` as before. The page settings in the editor are named in the administrator's language, show the values each number takes, and hold no larger one. `GET /api/v1/admin/document-templates/types/:code/builder-config` gives `min` and `max` of those fields.
