import { defineEnumLabels } from '@endora-commerce/admin-kit/lib';

/**
 * The join requests' enum labels (`specs/191-membership-join-requests/`
 * `contracts/admin-api.md` §3), each value through one key of this module's
 * bundle (`specs/conventions/module-i18n.md`): a value the map does not know
 * renders as itself, never as a key.
 */

export const joinRequestStateLabels = defineEnumLabels({
  awaiting_email_confirmation: 'joinRequests.state.awaiting_email_confirmation',
  pending: 'joinRequests.state.pending',
  approved: 'joinRequests.state.approved',
  rejected: 'joinRequests.state.rejected',
  withdrawn: 'joinRequests.state.withdrawn',
  expired: 'joinRequests.state.expired',
});

/** Who decides a request: the company's administrators or an operator. */
export const joinRequestRoutingLabels = defineEnumLabels({
  organization_administrators: 'joinRequests.routing.organization_administrators',
  operator: 'joinRequests.routing.operator',
});

/** Why a request waits for an operator. */
export const joinRequestOperatorReasonLabels = defineEnumLabels({
  setting: 'joinRequests.operatorReason.setting',
  no_active_administrator: 'joinRequests.operatorReason.no_active_administrator',
  target_not_active: 'joinRequests.operatorReason.target_not_active',
});

export const joinRequestDecidedByLabels = defineEnumLabels({
  organization_administrator: 'joinRequests.decidedBy.organization_administrator',
  operator: 'joinRequests.decidedBy.operator',
  registrant: 'joinRequests.decidedBy.registrant',
  system: 'joinRequests.decidedBy.system',
});

export const joinRequestOriginLabels = defineEnumLabels({
  registration: 'joinRequests.origin.registration',
  port: 'joinRequests.origin.port',
});
