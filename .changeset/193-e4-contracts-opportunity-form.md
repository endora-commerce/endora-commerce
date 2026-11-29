---
'@endora-commerce/contracts': minor
---

**The opportunity form is declared** (`specs/193-admin-form-extensions/` WP-E4, FR-001, FR-013, FR-080). Additive only.

- `OPPORTUNITY_FIELD_SET` (`opportunity`, owner `crm`) declares the fields of the admin Opportunity write contract: `title`, `organizationId`, `currency`, `customerAccountId`, `salesChannelId`, `assignedAdminUserId`, `valueMode`, `manualValue`, `expectedCloseDate`, `description` and `tagIds`. A server-enforced override is invited only on fields every bus writer projects, and never in a way the automatic creation for a placed Order or Quote Request could break: `title` and `valueMode` invite `validation` and `writePermission` (`valueMode` declares `systemValues: ['computed']`); `customerAccountId`, `salesChannelId`, `manualValue`, `expectedCloseDate` and `description` invite `writePermission` only. `organizationId`, `currency`, `assignedAdminUserId` and `tagIds` invite presentation kinds.
- `OPPORTUNITY_FORMS.create` (`opportunity.create`, sections `title`, `details`, `description`) and `OPPORTUNITY_FORMS.edit` (`opportunity.edit`, sections `valueAndDeadline`, `customer`, `channel`, `tags`, `description`).
- `AdminCreateOpportunityBodySchema` and `AdminUpdateOpportunityBodySchema`: the admin create and update bodies with an optional `extensions` member, forwarded unchanged to `crm.opportunity.create` / `.update`. The update body stays strict. `CreateOpportunityRequestSchema` and `UpdateOpportunityRequestSchema`, which `opportunityCommandPort` takes, are unchanged: the port carries `options.extensions`.
- `OpportunityDetailSchema` gains an optional `extensions` member, present when the detail is read with `?extensions=`.
- `OpportunityHookData` gains `description`, `expectedCloseDate` and `manualValue`, the after-state's fields the record does not carry, so the field set's writers project them. In memory only; `OpportunityOutbox` is unchanged. Additive.
