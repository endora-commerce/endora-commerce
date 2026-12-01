---
'@endora-commerce/mod-custom-fields': minor
---

Organization custom fields can be opened (issue #2067) to buyer edits on their account. The `organization` entity type offers the new input surface `organization.account`, and the definition editor's *Buyer input* fieldset shows a second checkbox, "Buyer can edit on their account", with the same rules as registration: only a field visible to customers, never a Page Builder field. The definitions table marks such a field with a *Buyer account* badge; the *Registration* badge now marks only the fields open at registration, where it used to mark a field open on any surface. `customFieldValueService` implements `validateAndMergeForCustomerInput` and `describeForCustomer`. The registration validator's behaviour is unchanged.
