---
'@endora-commerce/cli': patch
---

When `endora install --demo` cannot seed the demo data, its closing summary says so and names the command that runs the step again. It used to end with "Demo data was seeded" although the step had failed.
