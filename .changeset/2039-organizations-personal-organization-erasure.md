---
'@endora-commerce/mod-organizations': patch
---

**The personal organization scrub runs on the Command Bus as a declared erasure** (issue #2039; `specs/193-admin-form-extensions/` T134; D-300.54; constitution 4.7.0 XV).

- `PersonalOrganizationPort.anonymizeIfOrphaned` runs the retention sweep's scrub of a personal organization with no live member as a Command. It used to write the row and its audit entry in a transaction of its own, outside the bus. It writes the same fields, and the bus records the same one `organization.anonymized` entry, with no actor and the same names-only state, only when something changed. The audit log is unchanged.
- The organization field-set registration declares `erasures: [{ action: 'organization.anonymized', objectType: 'organization' }]`, so a deployment's narrowed `validation`, `requiredWhen` or `writePermission` on `name`, `registeredAddress` or `orderConfirmationEmails` never refuses the scrub. It is not a writer and not a hookable action.
- The scrub needs the service's Command Bus and an ambient tenant scope. The retention sweep's tick already opens a system scope, and the published composition passes the bus. A `PersonalOrganizationService` built without a bus now refuses `anonymizeIfOrphaned`, as it already refused the repair and the detach.
