/**
 * `check:command-coverage`'s ledger of hand-written audit sites (issue #1383).
 *
 * Until issue #1383 the check counted a hand-placed audit call — an
 * `auditLog.record(...)`, a `recordAuditFromContext(...)`, or a helper that
 * makes either — as coverage for a write. It reports each such site now as
 * `hand-written-audit`, and these are the sites the tree held when it started
 * to: each one is reported on every run and does not fail it.
 *
 * Keyed `<file key>:<unit>` — the file as `layout.keyOf` spells it and the unit
 * as the finding names it — rather than by line, so moving code inside a file
 * does not invalidate an entry and re-opening a site does not silently inherit
 * one. **Two-way**, in the idiom of `BARE_SUBSCRIPTIONS_TO_DRAIN`: an unledgered
 * site fails the build, and an entry that no longer describes one fails it too.
 * So the ledger only shrinks: converting a write to a Command, or documenting a
 * row with a `command-coverage-ignore` (the categories that allows are stated
 * once, in the header of `packages/cli/src/rules/command-coverage.ts`), means
 * deleting its entry in the same change.
 *
 * Every value names the issue the site drains under. The entries were measured
 * by running the check over the tree, never computed; re-measure the same way.
 */

/** Every site drains under issue #2474, one checklist per module. */
const TRACKING = '#2474 — hand-written audit sites, per module';

export const HAND_WRITTEN_AUDIT_TO_DRAIN: Readonly<Record<string, string>> = {
  'packages/modules/admin_users/src/backend/services/impersonation-service.ts:start': TRACKING,
  'packages/modules/assets_library/src/backend/services/assets-library.service.ts:#audit': TRACKING,
  'packages/modules/assets_library/src/backend/services/assets-library.service.ts:move': TRACKING,
  'packages/modules/assets_library/src/backend/services/assets-library.service.ts:moveMany': TRACKING,
  'packages/modules/assets_library/src/backend/services/assets-library.service.ts:patchAsset': TRACKING,
  'packages/modules/assets_library/src/backend/services/assets-library.service.ts:restore': TRACKING,
  'packages/modules/assets_library/src/backend/services/assets-library.service.ts:softDelete': TRACKING,
  'packages/modules/assets_library/src/backend/services/folders.service.ts:#audit': TRACKING,
  'packages/modules/assets_library/src/backend/services/folders.service.ts:createFolder': TRACKING,
  'packages/modules/assets_library/src/backend/services/folders.service.ts:deleteFolder': TRACKING,
  'packages/modules/assets_library/src/backend/services/folders.service.ts:patchFolder': TRACKING,
  'packages/modules/assets_library/src/backend/services/upload-pipeline.ts:run': TRACKING,
  'packages/modules/carts/src/backend/services/cart-admin-service.ts:reject': TRACKING,
  'packages/modules/carts/src/backend/services/cart-approval-service.ts:approve': TRACKING,
  'packages/modules/carts/src/backend/services/cart-approval-service.ts:onMemberRoleChanged': TRACKING,
  'packages/modules/carts/src/backend/services/cart-approval-service.ts:onRoleGainedOrderWithoutApproval': TRACKING,
  'packages/modules/carts/src/backend/services/cart-approval-service.ts:reArmWithin': TRACKING,
  'packages/modules/carts/src/backend/services/cart-approval-service.ts:reject': TRACKING,
  'packages/modules/carts/src/backend/services/cart-approval-service.ts:releasePendingApprovals': TRACKING,
  'packages/modules/carts/src/backend/services/cart-approval-service.ts:submitForApproval': TRACKING,
  'packages/modules/carts/src/backend/services/cart-audit-service.ts:record': TRACKING,
  'packages/modules/carts/src/backend/services/cart-audit-service.ts:recordWithin': TRACKING,
  'packages/modules/carts/src/backend/services/cart-service.ts:#getOrCreateForCustomerOn': TRACKING,
  'packages/modules/carts/src/backend/services/cart-service.ts:#recordLineAdded': TRACKING,
  'packages/modules/carts/src/backend/services/cart-service.ts:#restoreRejectedLinesInto': TRACKING,
  'packages/modules/carts/src/backend/services/cart-service.ts:addItem': TRACKING,
  'packages/modules/carts/src/backend/services/cart-service.ts:addItems': TRACKING,
  'packages/modules/carts/src/backend/services/cart-service.ts:mergeAnonymousIntoCustomer': TRACKING,
  'packages/modules/carts/src/backend/services/cart-service.ts:removeItem': TRACKING,
  'packages/modules/carts/src/backend/services/cart-service.ts:updateItem': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:DELETE /api/v1/admin/catalog/attachment-types/:id': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:DELETE /api/v1/admin/catalog/products/:id/bundle-slots/:slotId': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:DELETE /api/v1/admin/catalog/products/:id/bundle-slots/:slotId/options/:optionId': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:DELETE /api/v1/admin/catalog/products/:id/grouped-items/:itemId': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:DELETE /api/v1/admin/catalog/products/:id/links/:linkId': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:DELETE /api/v1/admin/catalog/products/:productId/packaging-units/:unitId': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:PATCH /api/v1/admin/catalog/attachment-types/:id': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:PATCH /api/v1/admin/catalog/products/:id/bundle-slots/:slotId': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:PATCH /api/v1/admin/catalog/products/:id/grouped-items/:itemId': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:PATCH /api/v1/admin/catalog/products/:productId/packaging-units/reorder': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:POST /api/v1/admin/catalog/attachment-types': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:POST /api/v1/admin/catalog/products/:id/bundle-slots': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:POST /api/v1/admin/catalog/products/:id/bundle-slots/:slotId/options': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:POST /api/v1/admin/catalog/products/:id/grouped-items': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:POST /api/v1/admin/catalog/products/:id/links': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:POST /api/v1/admin/catalog/products/:productId/gallery': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:PUT /api/v1/admin/catalog/products/:id/links/:kind/order': TRACKING,
  'packages/modules/catalog/src/backend/routes.admin.ts:registerCatalogAdminRoutes': TRACKING,
  'packages/modules/catalog/src/backend/services/catalog-bulk-update.service.ts:bulkUpdate': TRACKING,
  'packages/modules/catalog/src/backend/services/catalog-bulk-update.service.ts:recordSummaryAudit': TRACKING,
  'packages/modules/customer_accounts/src/backend/services/password-reset-service.ts:confirmReset': TRACKING,
  'packages/modules/mfa/src/backend/routes.admin.ts:POST /api/v1/admin/customers/:customerId/mfa/reset': TRACKING,
  'packages/modules/mfa/src/backend/routes.admin.ts:POST /api/v1/admin/mfa/reset-bulk': TRACKING,
  'packages/modules/mfa/src/backend/routes.public.ts:registerMfaPublicRoutes': TRACKING,
  'packages/modules/mfa/src/backend/routes.public.ts:registerVerifyRoute': TRACKING,
  'packages/modules/mfa/src/backend/routes.self-service.ts:registerMfaSelfServiceRoutes': TRACKING,
  'packages/modules/mfa/src/backend/services/mfa-admin-enforcement.service.ts:endUnprotectedAdminSessions': TRACKING,
  'packages/modules/mfa/src/backend/services/mfa-enrolment-service.ts:#audit': TRACKING,
  'packages/modules/mfa/src/backend/services/mfa-enrolment-service.ts:activate': TRACKING,
  'packages/modules/mfa/src/backend/services/mfa-enrolment-service.ts:disable': TRACKING,
  'packages/modules/mfa/src/backend/services/mfa-enrolment-service.ts:regenerateRecoveryCodes': TRACKING,
  'packages/modules/mfa/src/backend/services/mfa-enrolment-service.ts:reset': TRACKING,
  'packages/modules/mfa/src/backend/services/mfa-enrolment-service.ts:setup': TRACKING,
  'packages/modules/mfa/src/backend/services/social-identity-service.ts:signInAdmin': TRACKING,
  'packages/modules/mfa/src/backend/services/social-identity-service.ts:signInCustomer': TRACKING,
  'packages/modules/prompt_actions/src/backend/services/prompt-request.service.ts:auditExecution': TRACKING,
  'packages/modules/prompt_actions/src/backend/services/prompt-request.service.ts:auditRefusal': TRACKING,
  'packages/modules/prompt_actions/src/backend/services/prompt-request.service.ts:confirm': TRACKING,
  'packages/modules/prompt_actions/src/backend/services/prompt-request.service.ts:get': TRACKING,
  'packages/modules/prompt_actions/src/backend/services/prompt-request.service.ts:runInterpretation': TRACKING,
  'packages/modules/returns/src/backend/services/return-delivery-method-service.ts:#audit': TRACKING,
  'packages/modules/returns/src/backend/services/return-delivery-method-service.ts:create': TRACKING,
  'packages/modules/returns/src/backend/services/return-delivery-method-service.ts:remove': TRACKING,
  'packages/modules/returns/src/backend/services/return-delivery-method-service.ts:selectForCase': TRACKING,
  'packages/modules/returns/src/backend/services/return-delivery-method-service.ts:update': TRACKING,
  'packages/modules/returns/src/backend/services/return-reason-service.ts:#audit': TRACKING,
  'packages/modules/returns/src/backend/services/return-reason-service.ts:create': TRACKING,
  'packages/modules/returns/src/backend/services/return-reason-service.ts:remove': TRACKING,
  'packages/modules/returns/src/backend/services/return-reason-service.ts:update': TRACKING,
  'packages/modules/returns/src/backend/services/return-settlement-service.ts:#settle': TRACKING,
  'packages/modules/returns/src/backend/services/return-settlement-service.ts:#settleOffPlatform': TRACKING,
  'packages/modules/returns/src/backend/services/return-settlement-service.ts:settle': TRACKING,
  'packages/modules/returns/src/backend/services/return-shipment-service.ts:create': TRACKING,
  'packages/modules/returns/src/backend/services/return-shipment-service.ts:receive': TRACKING,
  'packages/modules/returns/src/backend/services/return-status-graph-service.ts:#audit': TRACKING,
  'packages/modules/returns/src/backend/services/return-status-graph-service.ts:createStatus': TRACKING,
  'packages/modules/returns/src/backend/services/return-status-graph-service.ts:deleteStatus': TRACKING,
  'packages/modules/returns/src/backend/services/return-status-graph-service.ts:replaceTransitions': TRACKING,
  'packages/modules/returns/src/backend/services/return-status-graph-service.ts:updateStatus': TRACKING,
  'packages/modules/returns/src/backend/services/return-transition-service.ts:apply': TRACKING,
  'packages/modules/settings/src/backend/services/settings-admin.service.ts:createGroup': TRACKING,
  'packages/modules/settings/src/backend/services/settings-admin.service.ts:deleteGroup': TRACKING,
  'packages/modules/settings/src/backend/services/settings-admin.service.ts:resetValues': TRACKING,
  'packages/modules/settings/src/backend/services/settings-admin.service.ts:resetValuesForSubset': TRACKING,
  'packages/modules/settings/src/backend/services/settings-admin.service.ts:setValue': TRACKING,
  'packages/modules/settings/src/backend/services/settings-admin.service.ts:setValueForAllChannels': TRACKING,
  'packages/modules/settings/src/backend/services/settings-admin.service.ts:setValueForSubset': TRACKING,
  'packages/modules/settings/src/backend/services/settings-admin.service.ts:updateGroup': TRACKING,
  'packages/modules/transactional_emails/src/backend/services/email-block.service.ts:#audit': TRACKING,
  'packages/modules/transactional_emails/src/backend/services/email-block.service.ts:create': TRACKING,
  'packages/modules/transactional_emails/src/backend/services/email-block.service.ts:delete': TRACKING,
  'packages/modules/transactional_emails/src/backend/services/email-block.service.ts:patch': TRACKING,
  'packages/modules/transactional_emails/src/backend/services/email-block.service.ts:setContent': TRACKING,
  'packages/modules/transactional_emails/src/backend/services/email-template.service.ts:#audit': TRACKING,
  'packages/modules/transactional_emails/src/backend/services/email-template.service.ts:create': TRACKING,
  'packages/modules/transactional_emails/src/backend/services/email-template.service.ts:delete': TRACKING,
  'packages/modules/transactional_emails/src/backend/services/email-template.service.ts:patch': TRACKING,
  'packages/modules/transactional_emails/src/backend/services/email-template.service.ts:setContent': TRACKING,
  'packages/modules/transactional_emails/src/backend/services/transactional-email.service.ts:audit': TRACKING,
  'packages/modules/transactional_emails/src/backend/services/transactional-email.service.ts:resetContent': TRACKING,
  'packages/modules/transactional_emails/src/backend/services/transactional-email.service.ts:saveContent': TRACKING,
  'packages/platform/src/lifecycle/services/orchestrator.ts:disable': TRACKING,
  'packages/platform/src/lifecycle/services/orchestrator.ts:enable': TRACKING,
  'packages/platform/src/lifecycle/services/orchestrator.ts:install': TRACKING,
  'packages/platform/src/lifecycle/services/orchestrator.ts:uninstall': TRACKING,
};
