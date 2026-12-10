---
"@endora-commerce/mod-mfa": patch
---

The `mfa.social_link` and `mfa.social_unlink` audit entries of a customer account no longer record the e-mail address the provider reported. They record the provider, the link row's `id`, `linkedAt` and `changedFields: ['email', 'provider', 'providerSubject']`, following `specs/conventions/audit-state.md`. An administrator's entries (`admin_user`) record the same and keep the e-mail address, because an administrator account is a platform-wide record. Entries written before this release are not changed. See the 0.115.0 upgrade notes.
