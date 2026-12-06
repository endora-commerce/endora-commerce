---
"@endora-commerce/platform": patch
---

`buildServer` no longer passes Fastify's deprecated `disableRequestLogging` option, so building a server no longer emits the FSTDEP023 deprecation warning. The option only restated Fastify's default: request logging is unchanged.
