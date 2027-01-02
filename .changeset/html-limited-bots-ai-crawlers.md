---
"@endora-commerce/cli": patch
---

For a storefront created with `endora new storefront`: GPTBot, ClaudeBot, Claude-User, Claude-SearchBot, PerplexityBot, CCBot and SeznamBot now get a page's title, canonical address and language links inside `<head>`, as Googlebot and the search engines already did, instead of streamed into the body when the page's metadata is slow. Browsers are unchanged. An existing storefront copy gets this by adding the same names to `htmlLimitedBots` in `storefront/next.config.js`.
