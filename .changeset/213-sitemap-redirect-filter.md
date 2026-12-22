---
'@endora-commerce/mod-seo': minor
---

The sitemap leaves out addresses that URL redirects would redirect.

- **Filter.** With `url_redirects` present, the per-channel sitemap omits every address a public redirect rule in force on the channel would redirect or answer `410` for, in that language only. The generator asks `urlRedirectMapPort.redirectSources` once per generation. A live page that is the source of a rule whose target only some signed-in buyers may see stays listed: that rule is not in the public map and never applies to a live page.
- **Staleness.** `url_redirects.rules.changed.v1` and `url_redirects.map.compiled.v1` each mark every channel's cached sitemap stale, so the next request rebuilds it.
- **Off.** While URL redirects is off, or on an instance without it, every address is listed as before. The manifest declares the edge as `nonBindingDependencies` kind `degrades-without` on `urlRedirectMapPort`.
