---
'@endora-commerce/mod-quote-requests': patch
'@endora-commerce/mod-i18n': patch
---

**Quote request parties: fixes from the owner's manual test** (`specs/196-quote-request-parties/`).

- The contact selects of *Create quote request* and *Change customer* name their groups "Branch accounts" and "Head-office accounts", and mark each head-office account as one in its own option, so a closed select still says which kind was chosen. The detail card's badge reads the same `contactRoleLabels` vocabulary (new key `parties.contact.role.branch`).
- *Change customer* opens with focus on Cancel and shows the current buyer, with its head office, in the buyer field instead of an empty, open search. A buyer the quote's payer does not pay for is said only as that refusal. A contact the dialog cannot keep is named neutrally on open (new key `parties.dialog.currentContact.current`); why it cannot stay is said as an error, with `aria-invalid`, once the operator leaves the select blank.
- The empty buyer search says what to type (`parties.branch.searchShort`).
- The list's *Currency* filter has the width of the other filters.
- The confirmation of *Prepare the customer's basket* is titled after its button (`rfq.detail.convert.title` in `@endora-commerce/mod-i18n`, en and pl).

A deployment that overrides these strings should review them.
