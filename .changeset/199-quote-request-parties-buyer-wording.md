---
'@endora-commerce/mod-quote-requests': patch
'@endora-commerce/mod-i18n': patch
---

**Quote request parties: the sentences name the buyer** (`specs/199-quote-request-parties/`, checkpoint B item 20).

The role a quote is for is called the buyer (pl: nabywca) in every sentence said for any buyer: the create form's contact, payer and loading notes, the *Change customer* dialog's payer and contact notes, and the `409 RFQ_PARTY_CHANGE_NOT_ALLOWED` and `409 RFQ_PAYER_NOT_CANDIDATE` messages (en, pl). The History entry of a parties change reads "Payer, buyer or contact changed" (`rfq.detail.history.entry.parties_changed` in `@endora-commerce/mod-i18n`). "Branch" (pl: oddział) stays only where the organization tree is meant: the hand-over of an accepted quote to a branch account, the branch group of contacts, the no-rollup hint and the branch search. A deployment that overrides these strings should review them.
