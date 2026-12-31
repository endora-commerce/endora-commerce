---
'@endora-commerce/mod-newsletter': minor
---

Issue #3755 — a deleted subscriber's consents are kept as proof. Whether an operator deletes the
subscriber or the customer account it belonged to is anonymised, each of its consent records is kept in
`customer_accounts`' archive of e-mail consents, in the same transaction as the deletion: the wording as
shown, when and where it was given, the double opt-in confirmation, how it ended, the last newsletter
e-mail and the address, encrypted. The address then gets one new transactional e-mail,
`newsletter_erasure_notice` (English and Polish): it is off the list, no marketing e-mail follows, and a
record of the consent is kept in a separate archive until the date the archive stored, seen only by
authorised staff. It goes out although the address is suppressed for newsletters, but not to a
hard-bounced address, not for an unconfirmed sign-up, and not when no proof was kept. Once it is sent
or given up, its address is removed from the new `newsletter_erasure_notices` table and from its
delivery records. Without a usable `SETTINGS_SECRET_ENCRYPTION_KEY` the subscriber is still deleted,
nothing is kept, and the audit entry says how many consents were not kept and why; the delete dialog
says beforehand which applies (`GET /api/v1/admin/newsletter/subscribers/deletion-proof`). The audit
entries `newsletter_subscriber.delete` and `newsletter_subscriber.erase_for_account` gain `archived`,
`alreadyArchived`, `notArchived`, `reason` and `notices`. The manifest declares a `refuses-without` edge
on `customer_accounts`' `consentProofArchivePort`, and `@endora-commerce/mod-customer-accounts` is a new peer
dependency, for the port's type.

**Upgrading:** subscribers deleted before this version have no proof; their consent records were
deleted with them.

Polish: Usunięty subskrybent zostawia dowód swoich zgód w archiwum zgód e-mailowych, a jego adres dostaje
jedną wiadomość o usunięciu z listy i o tym, do kiedy zapis zgody jest przechowywany. **Aktualizacja:**
subskrybenci usunięci przed tą wersją nie mają dowodu; ich rekordy zgód zostały usunięte razem z nimi.
