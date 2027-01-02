---
"@endora-commerce/platform": patch
---

The error envelope names a module in a refusal's sentence by the module's translated name (`module.name` in the module's own bundle, the name the Modules screen shows), in the response's language. It applies to every translated refusal whose `details.module` names a module: `MODULE_DISABLED`, `DELIVERY_METHOD_USAGE_UNKNOWN`, `PAYMENT_METHOD_USAGE_UNKNOWN` and `RECORD_MERGE_BUSY` among them. When no bundle names the module, as for an overlay module that ships no translations, the sentence uses the manifest's `name`, as the Modules screen does; it shows the id only when neither is known. `composeErrorEnvelopeOptions` takes the resolved manifests as `moduleManifests` for that fallback, and `registerErrorEnvelope` reads it as `moduleNames`. The id stays in `details.module` (#3998).
