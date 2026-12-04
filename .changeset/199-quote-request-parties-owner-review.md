---
'@endora-commerce/mod-quote-requests': patch
'@endora-commerce/mod-i18n': minor
---

**Quote request parties: fixes from the owner's manual test** (`specs/199-quote-request-parties/`).

- The contact selects of *Create quote request* and *Change quote parties* name their groups "Branch accounts" and "Head-office accounts" ("Buyer accounts" when the buyer is itself a head office or a standalone company, new key `parties.contact.group.buyer`), stand at the full width of the create screen, and mark each head-office account as one in its own option, so a closed select still says which kind was chosen. The detail card's badge reads the same `contactRoleLabels` vocabulary (new key `parties.contact.role.branch`, "Buyer account").
- The create screen's parties card is titled "Quote parties" (pl: "Strony oferty"), and *Change customer* is now *Change quote parties*, its button, title, saved toast and re-read refusal alike (`parties.section`, `parties.change`, `parties.dialog.title`, `parties.dialog.saved`, `parties.dialog.closedAfterReread`). The create screen's two channel warnings say the buyer, from the module's new keys `parties.create.noChannelWarning` and `parties.create.channelsLoadError`; core's `rfqCreate.section.customer`, `rfqCreate.noChannelWarning` and `rfqCreate.channelsLoadError` had no other reader and are removed from `@endora-commerce/mod-i18n` (en, pl); a deployment that overrides them should move its override to the new keys.
- *Change quote parties* opens with focus on Cancel when the buyer search is its first field, and shows the current buyer, with its head office, in the buyer field instead of an empty, open search. A buyer the quote's payer does not pay for is said only as that refusal. A contact the dialog cannot keep is named in a neutral note that says why it cannot stay (new keys `parties.dialog.currentContactNeutral.*`, replacing the removed `parties.dialog.currentContact.*`); once the operator leaves the select blank, the error says only that a contact is required (`parties.contact.required`), with `aria-invalid`.
- The empty buyer search says what to type: 2 characters of a name, or a full tax ID (`parties.branch.searchShort`).
- The list's *Currency* filter has the width of the other filters.
- The confirmation of *Prepare the customer's basket* is titled after its button (`rfq.detail.convert.title` in `@endora-commerce/mod-i18n`, en and pl).

A deployment that overrides these strings should review them.

**Breaking for translation overrides of `@endora-commerce/mod-i18n`, hence `minor`.** Three keys are removed (en, pl), so an instance override of one of them is no longer read. Move it to the `@endora-commerce/mod-quote-requests` key that replaces it:

- `rfqCreate.section.customer` → `parties.section`
- `rfqCreate.noChannelWarning` → `parties.create.noChannelWarning`
- `rfqCreate.channelsLoadError` → `parties.create.channelsLoadError`

`rfq.detail.convert.title` keeps its key; only its value changes, so an override of it keeps working. The upgrade note is `docs/docs/upgrading-an-instance/0.114.0.md` § *Quote request parties*.
