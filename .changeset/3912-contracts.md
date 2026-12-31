---
"@endora-commerce/contracts": minor
---

A support session can now be opened on a storefront served from another host than the API (#3912). `impersonationStartResponseSchema` gains a required `storefrontHandoff: { url, expiresAt }`, and `ImpersonationStartResult` of `ImpersonationPort.start` gains `storefrontHandoff: ImpersonationStorefrontHandoff`; `ImpersonationStartInput` gains an optional `salesChannelId`. New: `IMPERSONATION_STOREFRONT_COMPLETE_PATH`, `IMPERSONATION_STOREFRONT_END_PATH`, `IMPERSONATION_HANDOFF_EXCHANGE_PATH`, `IMPERSONATION_HANDOFF_TTL_SECONDS`, `impersonationHandoffExchangeRequestSchema` / `impersonationHandoffExchangeResponseSchema`, `impersonationEndResponseSchema`, `SalesChannelStorefrontUrlSettingSchema` and the error code `IMPERSONATION_HANDOFF_INVALID`. `isStorefrontDocumentPath` answers `false` for `/auth/impersonation/complete` and `/auth/impersonation/end`. A module implementing `ImpersonationPort` itself must now return `storefrontHandoff`.
