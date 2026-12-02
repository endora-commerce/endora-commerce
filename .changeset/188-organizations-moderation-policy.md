---
"@endora-commerce/mod-organizations": minor
---

Moderation is a policy point (`specs/188-policy-points/` WP-B). The moderation setting becomes the default
rule of `organizations.moderation`; a deployment, or a third-party package it grants in `divergence.ts`,
contributes rules beside it, any hold wins, a failing rule holds and nothing rejects. With no contributed
rule the outcomes, e-mails and events are unchanged. Each evaluation is recorded by
`organization.moderation.record_evaluation` in the new table `organization_moderation_evaluations`
(migration `20261130T221738_organizations_moderation_evaluations`) and audited; an approval runs the
approve Command as its child with the source `organizations.moderation`. The policy is evaluated again when
a pending Organization's deferred registry lookup resolves (`organization.tax_id_validation.resolved.v1`),
and that evaluation is recorded and applied only when a contributed rule takes part.
The admin list shows a pending Organization's reasons (`moderation`), `GET
/api/v1/admin/organizations/:id/moderation-evaluations` its history, the Organization page both, and the
palette action `open-moderation-queue` opens `/organizations/moderation`.

`OrganizationModerationService`'s fifth constructor argument is now the moderation policy's collaborators
instead of a mode resolver, and `handleNewlyRegistered` is replaced by `evaluateModeration(id, trigger)`.
