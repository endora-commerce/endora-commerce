---
'@endora-commerce/contracts': minor
---

The compiled redirect map marks the rules `url_redirects` wrote itself when a page moved: `CompiledRedirectMap.automatic` holds their indexes and is absent when there is none, `RedirectRuleDescriptor.automatic` sets it, and a redirect decision of `matchRedirect` carries `automatic: true` for such a rule. A storefront uses it to check the map before it follows one, and to keep the answer out of every cache.
