---
---

Development only: the admin app and the packages that build or test with Vite (`admin-kit`, `admin-shell`, `contracts`, `email-components`, `page-builder-core`) now declare their own Node.js type definitions, so an automated dependency update keeps one Node.js types version for Vite and Vitest across the workspace; no package publishes anything different.
