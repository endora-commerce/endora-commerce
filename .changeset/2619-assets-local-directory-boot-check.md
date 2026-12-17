---
"@endora-commerce/mod-assets-library": patch
---

The local storage adapter's check now creates a missing base directory and proves a file can be written there, instead of reading permission bits, and its failure names the path. The module runs that check once when the API or the worker starts: when the local assets directory cannot be written, it logs one error line naming the path, the process's user and group ids, the one-off `chown` of the volume that an image older than 0.115.0 created, and the `assets.local.base_dir` setting as the alternative. Start-up continues either way.
