import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { OrganizationInvitation } from '../entities/organization-invitation.entity.js';

export interface AcceptOrganizationInvitationInput {
  readonly invitationId: string;
  readonly organizationId: string;
  /** The account the accept created, through `customer_accounts`' `customer_account.create`. */
  readonly customerAccountId: string;
}

/**
 * `organization.invite_accept` (issue #2470; constitution XIII) — an invitation
 * consumed by the account its accept created.
 *
 * The account is `customer_accounts`' row and its own Command,
 * `customer_account.create`, runs first (`InvitationService.acceptByToken`
 * says why the order is that one). This Command is the invitation's half: it
 * stamps `consumedAt` and records one entry against the Organization, in the
 * same transaction. The invitation was checked before the account was created,
 * and the stamp is unconditional, as it was before the accept was a Command.
 *
 * The entry names the account and the role by id, never the address
 * (`specs/conventions/audit-state.md`, D-288) — the state the hand-written entry
 * recorded before, so the Organization's history is continuous.
 */
export function makeAcceptOrganizationInvitationCommand(input: AcceptOrganizationInvitationInput): Command<void> {
  return {
    action: 'organization.invite_accept',
    objectType: 'organization',
    objectId: input.organizationId,
    run: async ({ em }) => {
      const invitation = await em.findOne(OrganizationInvitation, {
        id: input.invitationId,
        organizationId: input.organizationId,
      });
      if (!invitation) {
        throw new HttpError(
          400,
          ERROR_CODES.TOKEN_INVALID_OR_EXPIRED,
          'Invitation is invalid or has already been consumed.',
        );
      }
      invitation.consumedAt = new Date();
      await em.flush();
      return {
        result: undefined,
        before: null,
        after: {
          organizationRoleId: invitation.organizationRoleId,
          customerAccountId: input.customerAccountId,
        },
      };
    },
  };
}
