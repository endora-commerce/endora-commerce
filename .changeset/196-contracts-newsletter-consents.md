---
'@endora-commerce/contracts': minor
---

**Newsletter consent definitions** (`specs/196-newsletter-consents/`). New shapes in `newsletter.ts`, section (11) *Consents*: the consent vocabulary (`NEWSLETTER_CONSENT_TYPES` — the forms module's consent kinds — `newsletterConsentCodeSchema`, `NEWSLETTER_CONSENT_SOURCES`, `newsletterConsentTextsSchema`, `NEWSLETTER_DEFAULT_CONSENT_CODE`), the public read `GET /api/v1/newsletter/consents` (`publicNewsletterConsentSchema`, strict), the admin definition CRUD (`newsletterConsentDefinitionSchema`, `newsletterConsentDefinitionListResponseSchema`, the create, update and move request schemas — the update schema refuses `code`), the `422 NEWSLETTER_CONSENT_REQUIRED` details (`newsletterConsentRequiredDetailsSchema`), and the subscriber evidence and export shapes (`subscriberConsentRecordSchema`, `subscriberConsentCsvEntrySchema`, `NEWSLETTER_SUBSCRIBER_CSV_COLUMNS`, whose first eight columns are today's).

`subscriberDetailSchema` gains `consents` (the subscriber's consent records, newest first) and `consentWithoutRecords` (consent recorded before itemised records); both are required members of the read shape, so a hand-built `SubscriberDetail` needs them. `subscriberListQuerySchema` gains the optional `missingConsent` filter. `NEWSLETTER_CONSENT_SOURCES`, `newsletterConsentSourceSchema` and `newsletterConsentTextSchema` now sit beside the rest of the consent vocabulary at the top of `newsletter.ts` (same exports).

The public subscribe, self subscribe and admin subscriber-create requests gain optional `consents` (ticked codes, read leniently) and — for the first two — `language`. Existing payloads stay valid.

`ERROR_CODES` gains `NEWSLETTER_CONSENT_REQUIRED`, `NEWSLETTER_CONSENT_CODE_TAKEN`, `NEWSLETTER_CONSENT_GRANTED` and `NEWSLETTER_CONSENT_TEXT_MISSING`; `ChannelMemberEntityTypeSchema` gains `newsletter-consent-definition`; `NEWSLETTER_STOREFRONT_CACHE_TAGS` (`newsletter:consents`) names the storefront's cached consent read. A total map over `ChannelMemberEntityType` needs the new member.
