---
---

Comments only: in `@endora-commerce/mod-carts`, the abandonment sweep's `abandonment_swept` rows carry a `command-coverage-ignore` comment saying why they are written outside a Command: the sweep is system-initiated (the scheduled tick, or the `carts abandonment-sweep` command), with no operator and no Command in scope. No code, export or audit-log entry changes.
