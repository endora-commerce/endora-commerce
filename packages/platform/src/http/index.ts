/**
 * The HTTP layer's published surface. Peer of `kernel/`, `events/`, `tenancy/`,
 * `commands/`; becomes the `./http` subpath of `@endora-commerce/platform`
 * (feature 080, D-160.1/D-160.7), and that subpath is the boundary a future
 * `@endora-commerce/http` would take (D-160.6).
 *
 * **This barrel is a package boundary in waiting, so it carries this
 * directory's symbols and nothing else.** Re-exporting a kernel or tenancy
 * symbol here to save a consumer one import line spends the split option for a
 * convenience.
 *
 * What is deliberately absent, and why — `contracts/host-package.md` §1.3/§1.4
 * classifies each of these as host-internal reach that no packaged module may
 * have:
 *
 *  - `registerErrorEnvelope` / `ErrorEnvelopeOptions` (`error-envelope.ts`) — a
 *    composition root calls the registrar once and no module calls it at all.
 *    The file is deliberately **not** split: `ErrorEnvelopeOptions` is the
 *    injection seam D-52/D-53 cite for a platform file that needs something a
 *    module owns, and separating it from its handler would break that pattern.
 *  - `ModulePlugin` (`server.ts`) — a composed module ships `backend.ts` and
 *    uses `ctx.routes` (D-103). A module still carrying a `plugin.ts` converts
 *    before it can be packaged.
 *  - `testAdminUserId` / `TestActorCarrier` (`test-actor-carrier.ts`) — the file
 *    exists to narrow this repository's test-harness Fastify augmentation. An
 *    installed package has no relationship to that harness.
 *  - `ApiInterceptorRegistry` (`interceptors/`) — `ctx.interceptors` is the
 *    composed seam.
 *
 * **One import here is not an export**, and it is load-bearing rather than
 * stylistic. `./request-actor.js` declares `request.actor` and
 * `request.adminActor` on `FastifyRequest` and exports no symbol at all; an
 * ambient augmentation reaches a program only if the file declaring it is *in*
 * that program, so the barrel imports it for its side effect and every consumer
 * of this subpath gets the declaration without naming a file
 * (`specs/110-instance-repository/` T118b).
 *
 * Deleting it does not break a build *here* — the platform compiles as one
 * program and `include` puts that file in it whatever anybody imports — it
 * breaks `request.actor` in every consumer at once. Measured: with the line
 * commented out and every package rebuilt, `pnpm --filter backend run
 * typecheck` reports **29** `TS2339: Property 'actor' does not exist` against
 * **0** with it.
 */
import './request-actor.js';
// The `salesChannelAccess` route option (feature 154), carried the same way.
import './sales-channel-access-option.js';
// The `logMaskedParameters` route option, carried the same way.
import './log-masked-parameters-option.js';
// The same for `request.responseLanguage()` (feature 155, D3/D4).
import './response-language.js';
// And for `request.responseMessage()` (issue #2143).
import './response-messages.js';
// The `config.request` route option (issue #3432).
import './request-shapes.js';

export { HttpError } from './error-envelope.js';
export { localizableError } from './localizable-detail.js';
export type { LocalizableMessageRef } from './localizable-detail.js';
// Also carries the `adminGuard` route option, the way the imports above carry theirs.
export { AdminRouteWithoutGuardError } from './admin-route-guard.js';
export {
  productAudienceOf,
  markPersonalisedPricing,
  pricedAudienceOf,
  providePricingSubjectResolver,
  type PricingSubjectResolver,
} from './product-audience.js';
export { StorefrontRevalidator } from './storefront-revalidator.js';
export { encodeCursor, decodeCursor } from './cursor.js';
export {
  OUTBOUND_ALLOW_LIST_ENV,
  OUTBOUND_LIMITS,
  classifyOutboundAddress,
  isOutboundAddressAllowed,
  parseOutboundAllowList,
  outboundAllowListFromEnv,
  validateOutboundUrl,
  refuseForbiddenOutboundAddresses,
  checkOutboundDestination,
  resolveOutboundHost,
  outboundFetch,
  outboundFetchLike,
  assertOutboundDestination,
  assertOutboundHost,
  outboundDestinationSettingValidator,
  OutboundDestinationRefusedError,
  OutboundTransferError,
  type OutboundAddressClass,
  type OutboundAllowList,
  type OutboundRefusalReason,
  type OutboundUrlVerdict,
  type OutboundResolver,
  type OutboundResolvedAddress,
  type OutboundGuardOptions,
  type OutboundRequestInit,
  type OutboundFetchOptions,
  type OutboundFieldOptions,
} from './outbound-destination.js';
