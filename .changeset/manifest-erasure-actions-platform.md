---
"@endora-commerce/platform": minor
---

The form seal reads every composed manifest's `erasureActions` (ruling D-296.13,
issue #2189) and adds each to the sealed erasure set beside the field sets' `erasures`, so
`ctx.erasureGrant(action)` mints its grant and the command-middleware seal shields it from
catch-all and prefix `admit`s. `formDeclarationsFrom` carries the lists as
`FormDeclarationsInput.erasureActions`; `composeModules` keeps only the listings of modules it
composes. A listed action is the listing module's whatever its namespace. Composition refuses, with a `FormCompositionError`:

- `duplicate-erasure-action` (new): two modules list one action;
- `erasure-owner-mismatch`: the action is another module's hookable action, or lies in another
  module's hookable namespace or in a namespace another module declares an erasure in;
- `erasure-is-writer`: the action is listed in a `ruleCheckActions`, or registered as a field-set
  writer;
- `erasure-declared-twice` (new): a field set also declares the action an erasure.

Upgrade note: https://docs.commerce.endora.software/upgrading-an-instance/0.114.0/#after-0-114-0-erasure-admission
