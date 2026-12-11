---
"@endora-commerce/cli": patch
---

`check:entry-presence` and `check:entry-scope` no longer treat module `src/admin/**` sources as backend entry points, so a browser `setInterval` in an admin `.ts` hook is not reported as missing `isPresent` / platform scope.
