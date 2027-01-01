---
'@endora-commerce/mod-customer-accounts': minor
---

An account holder is told, before anything happens, that a record of their e-mail consents is kept after
the account is deleted (#3755). `GET /api/v1/me/communication-consents` answers `proofKeeping`: the years
the proof archive keeps a proof, from the same source its deletion dates are counted with, and whether the
proof keeps the address, which it does only under a usable `SETTINGS_SECRET_ENCRYPTION_KEY`. The storefront
page **E-mail consents** shows one paragraph under its introduction while the customer has a consent: what is
kept, for how many years counted from the end of the year, who sees it, and that no e-mail is sent from it.
Without a usable key it does not mention the address. `communicationConsentPort` answers the same through
`proofKeeping()`.

**Upgrade note — your storefront.** The storefront is yours, so copy the change into it: in
`app/(account)/account/communication-consents/page.tsx`, the paragraph after
`communicationConsents.list.intro` and the function `proofKeepingNotice`; in
`lib/i18n/messages/communication-consents.ts`, the keys `communicationConsents.list.proofKept.address`,
`.noAddress`, `.access` and the plural group `communicationConsents.list.proofKept.period` (`.one`, `.few`,
`.many`, `.other`), in English and Polish. A storefront without them shows no paragraph; one that has them
and talks to an older backend shows none either.

Polish: Klient dowiaduje się na stronie **Zgody na e-maile**, że po usunięciu konta sklep zachowa zapis jego
zgód, przez ile lat i czy z zaszyfrowanym adresem. **Aktualizacja:** sklep ma własną kopię storefrontu, więc
skopiuj akapit z `app/(account)/account/communication-consents/page.tsx` (z funkcją `proofKeepingNotice`) i
nowe klucze `communicationConsents.list.proofKept.*` z `lib/i18n/messages/communication-consents.ts`, po
angielsku i po polsku.
