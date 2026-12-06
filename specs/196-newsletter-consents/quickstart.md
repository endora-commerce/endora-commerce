# Quickstart: verifying newsletter consents by hand

**Feature**: `specs/196-newsletter-consents/` — a manual walk-through per user story, for the reviewer
of each merge request. Automated coverage is in `tasks.md`.

## 0. Setup

```bash
export PATH=~/.nvm/versions/node/v22.22.2/bin:$PATH
pnpm install --frozen-lockfile
pnpm run build:packages
pnpm run dev:infra
pnpm run setup          # db:fresh, then module:install --all — the migration seeds newsletter_marketing
pnpm run dev
```

Admin: `http://localhost:5173`, storefront: `http://localhost:3000`, API: `http://localhost:3001`
(use the ports your `.env` sets). Sign in to the admin with a role holding `newsletter:write`.

## After MR A — definitions

1. ⌘K → "Consents" opens `/newsletter/consents`. The list shows `newsletter_marketing` (marketing,
   required, active, all channels) with a **Not yet reviewed** badge.
2. Create `privacy_policy` (privacy, required) with `en-US` text containing a link, and **no** `pl-PL`
   text → the row shows an "untranslated: pl-PL" badge (US2-3).
3. Try to create a second `privacy_policy` → `409 NEWSLETTER_CONSENT_CODE_TAKEN`, shown in place.
4. Save `newsletter_marketing` unchanged → the *Not yet reviewed* badge goes away (FR-006).
5. Bind `privacy_policy` to one channel only. Public read per channel:

   ```bash
   curl -s 'http://localhost:3001/api/v1/newsletter/consents?language=pl-PL' -H 'x-sales-channel: default' | jq
   curl -s 'http://localhost:3001/api/v1/newsletter/consents?language=pl-PL' -H 'x-sales-channel: <other>' | jq
   ```

   The bound channel lists both (privacy in `en-US`, `language: "en-US"` — the default-language
   fallback); the other lists only `newsletter_marketing`. Members are exactly
   `code, type, required, position, text, language` (FR-004).
6. Delete a never-granted definition → 204. Audit log: entries
   `newsletter_consent_definition.{create,update,delete}` hold codes, flags, `changedFields` such as
   `texts.pl-PL`, and no text.
7. Switch the newsletter off (`/platform/modules`) → the Consents screen and palette action disappear;
   `GET /api/v1/newsletter/consents` answers 503 `MODULE_DISABLED`. Switch it back on.

## After MR B — surfaces send codes

1. Page Builder: add `newsletter.Signup`, open its settings → "Consents" picker lists the definitions;
   select `privacy_policy` then `newsletter_marketing`, write a footnote. Publish.
2. Storefront page: two checkboxes in that order, labelled with the definition texts, footnote below
   (US3-1). Deselect everything in the editor → the required set is still rendered, and the picker shows
   the "required consents will still be shown" notice (US3-2).
3. Open an old page whose block still has `consentLabel` → the block renders the definitions, not the old
   label; its settings show the old label read-only with "Create a consent from this text", which opens
   the Consents editor prefilled (FR-021).
4. With JavaScript: leave one required box unticked and submit → error at that box only, focus moves
   there, the e-mail stays (US3-3). Without JavaScript (disable JS in the browser): the server still
   accepts (no enforcement before C) — check the network tab that `consents=` values are posted.
5. Registration page and account newsletter page show the same checkboxes (US6). The contact form's
   newsletter opt-in shows the definitions while the newsletter is on (OQ-1, recommended option).
6. Switch `cms` off: the newsletter stays on; registration and the account page still render the consents.

## After MR C — enforcement and evidence

1. Direct API, both required definitions active on `default`:

   ```bash
   curl -si -X POST http://localhost:3001/api/v1/newsletter/subscribe -H 'content-type: application/json' \
     -d '{"email":"a@example.test","channelCode":"default"}'
   # 422 NEWSLETTER_CONSENT_REQUIRED, details.missingConsentCodes = both codes, in definition position order
   curl -si -X POST http://localhost:3001/api/v1/newsletter/subscribe -H 'content-type: application/json' \
     -d '{"email":"a@example.test","channelCode":"default","consents":["newsletter_marketing"]}'
   # 422 naming privacy_policy only
   curl -si -X POST http://localhost:3001/api/v1/newsletter/subscribe -H 'content-type: application/json' \
     -d '{"email":"a@example.test","channelCode":"default","language":"pl-PL","consents":["newsletter_marketing","privacy_policy","bogus"],"text":"ignored"}'
   # 200; the subscriber exists
   ```

   After the two refusals there is no subscriber, no e-mail in the console sink and no audit entry
   (US1-1, US1-2). After the third: admin → subscriber detail shows two records, newest first, with the
   `pl-PL` text for `newsletter_marketing` and the `en-US` fallback text and language for
   `privacy_policy`; `bogus` and `text` left no trace (US1-3 – US1-5).
2. No-JS block: disable JavaScript, tick nothing, submit → the page reloads at the block with an error at
   each checkbox; the URL carries `newsletter=error&reason=consent&missing=…&nlBlock=…` (US3-4).
   Make a third definition required in the admin **without** reloading the page and submit with both
   visible boxes ticked → the general "reload" message (US3-5).
3. Unsubscribe via the e-mail link → both records show a withdrawal time; subscribe again → four records,
   two withdrawn, two active; the CSV row carries all four in the `consents` column; the first eight
   columns are unchanged (US4, US5-1).
4. Filter the subscriber list by "Missing consent: privacy_policy" → subscribers created before the
   definition became required are listed and are still `active` (FR-024).
5. Delete a subscriber → its records are gone (SQL: `select count(*) from newsletter_subscriber_consents
   where subscriber_id = '<id>'` → 0) and the address is in `newsletter_suppressions` (US5-3).
6. Register a customer with both newsletter boxes ticked → subscribed with source `registration`; with one
   ticked → account created, notice "the newsletter subscription was not made"; with none → no notice
   (US6-1 – US6-3).
7. Soft-delete that customer, then run the anonymisation sweep (or `customer_account` anonymize from the
   admin) → the subscriber and its records are gone; the address is suppressed (US5-4). Repeat with the
   newsletter **off** during the anonymisation, switch it back on, and run the maintenance tick → erased.
8. Merge the customer's organization into another → the subscriber moves and its records are unchanged
   (US5-5).
