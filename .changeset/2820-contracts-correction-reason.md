---
'@endora-commerce/contracts': minor
---

A corrective invoice can state its reason and its cause. Every addition is optional, so a record, a payload or an implementation written for 0.116.0 still compiles and parses.

- New `correctionCauseSchema`, `CORRECTION_CAUSES` and the type `CorrectionCause`: `return`, `complaint`, `refused_parcel` or `mixed`. The type is marked `@extensible`: a consumer that meets a value it does not know treats the correction as `mixed` and reads its `correctionReason`.
- New `CORRECTION_REASON_MAX_LENGTH`, `256`.
- `InvoiceRecord`, which `invoiceReadPort` returns, gains `correctionReason?: string | null` and `correctionCause?: CorrectionCause | null`.
- `invoiceCorrectedEventSchema` (`invoice.corrected.v1`) and `invoiceDetailSchema` gain `correctionReason`, a string of at most 256 characters, and `correctionCause`, both optional and nullable.
