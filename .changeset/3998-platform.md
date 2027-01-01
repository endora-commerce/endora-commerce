---
"@endora-commerce/platform": patch
---

The error envelope names a module in a refusal's sentence by the module's translated name (`module.name` in the module's own bundle, the name the Modules screen shows), in the response's language. It applies to every translated refusal whose `details.module` names a module: `MODULE_DISABLED`, `DELIVERY_METHOD_USAGE_UNKNOWN`, `PAYMENT_METHOD_USAGE_UNKNOWN` and `RECORD_MERGE_BUSY` among them. The id stays in `details.module`, and the sentence falls back to it when no name is known (#3998).
