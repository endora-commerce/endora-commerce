---
---

Tests only: `invoices`, `carts`, `invoice_ledger`, `pwa` and `credit_limits` each gain an audit-state key list and tests that check what their audit-log entries record, and three of them list `@endora-commerce/test-kit` as a devDependency. The new key lists are not reachable through any package export, and nothing a package publishes behaves differently.
