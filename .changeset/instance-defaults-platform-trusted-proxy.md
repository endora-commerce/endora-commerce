---
"@endora-commerce/platform": patch
---

`buildServer` reads `TRUSTED_PROXY_HOPS` / `TRUSTED_PROXY_ADDRESSES` itself when no `trustedProxy` option is passed, so every entry point that builds a server gets the deployment's setting — including the ones `endora new instance` rendered, which passed nothing and left the proxy as every request's client. An explicit `trustedProxy` still wins over the environment, and a value the parser refuses makes `buildServer` reject with `TrustedProxyConfigError`. An entry that already parsed the variables and passed the result behaves as before; the call can be removed.
