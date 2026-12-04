---
'@endora-commerce/mod-quote-requests': patch
---

**Quote request parties: `parties-fill` stops when a module it needs is off** (`specs/199-quote-request-parties/`, T041).

`pnpm run cli quote_requests parties-fill [--apply]` no longer lists every quote as failed when a module it reads through is disabled: the `ModuleDisabledError` ends the command with that error, in a dry run and with `--apply`.
