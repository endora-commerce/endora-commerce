---
'@endora-commerce/cli': patch
---

`endora upgrade` now reports a file it wrote because the instance had none, such as the root `.dockerignore` or `backend/tsconfig.apps.json`, as "written — there was none". It no longer reports such a file as "brought to this release's rendering", which read as if an existing file had been replaced. An existing `.dockerignore` is still left as it is and not reported.
