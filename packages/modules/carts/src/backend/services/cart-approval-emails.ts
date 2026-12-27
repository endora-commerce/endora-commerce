import { accountMessageLanguage } from '@endora-commerce/contracts';
import type {
  CustomerAccountReadPort,
  CustomerAccountRecord,
  OrganizationDetailsPort,
  OrganizationPermissionPort,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import { ModuleDisabledError, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import type { Cart } from '../entities/cart.entity.js';
import {
  CART_APPROVAL_REQUESTED_EMAIL_CODE,
  CART_APPROVED_EMAIL_CODE,
  CART_REJECTED_EMAIL_CODE,
} from '../email-templates/cart-approval-defaults.js';
import type { CartEmailDispatch } from './cart-approval-service.js';

export {
  CART_APPROVAL_REQUESTED_EMAIL_CODE,
  CART_APPROVED_EMAIL_CODE,
  CART_REJECTED_EMAIL_CODE,
} from '../email-templates/cart-approval-defaults.js';

/**
 * Why a cart-approval e-mail did not go out. Every one is written to the log
 * and costs nothing else: the approval transition it announces has already
 * been flushed when the dispatch is called, and stands.
 */
export type CartApprovalEmailNotSentReason =
  /** No transactional sender is wired in this composition. */
  | 'no_sender'
  /** No address resolves: the buyer is gone, or nobody in the Organization approves carts. */
  | 'no_recipient'
  /** The operator switched this e-mail off on the templates screen. */
  | 'deactivated'
  /** No mailer is wired behind the sender. */
  | 'no_transport'
  /** No definition exists for this code yet. */
  | 'no_definition'
  /** No mail server is configured: the message was only written to the log (issue #186). */
  | 'logged'
  /** A module this e-mail reads through is switched off. */
  | 'module_disabled'
  /** The send raised. */
  | 'failed';

export type CartApprovalEmailLog = (message: string, context: Record<string, unknown>) => void;

type ChannelLanguages = { readonly languages: readonly string[]; readonly defaultLanguage: string };

/** The shop's cart page, where a buyer orders an approved cart or reads why it was rejected. */
const CART_PATH = '/cart';
/** One cart of the Organization, where an approver answers it. */
const organizationCartPath = (cartId: string): string => `/organization/carts/${encodeURIComponent(cartId)}`;

export interface CartApprovalEmailDeps {
  /**
   * `transactional_emails`' late-bound sender, read per send: it answers
   * `undefined` until that module has announced it.
   */
  sender: () => TransactionalEmailSender | undefined;
  /** `customer_accounts`' read port — the buyer, the actor and the Organization's approvers. */
  customerAccounts: Pick<CustomerAccountReadPort, 'findById' | 'listByOrganization'>;
  /** `organizations`' read port — the Organization's name. */
  organizations: Pick<OrganizationDetailsPort, 'findById'>;
  /** `organizations`' permission port — which roles hold `carts.approve` (FR-033). */
  permissions: Pick<OrganizationPermissionPort, 'rolesHolding'>;
  /** The languages of the store the cart belongs to, `null` when it does not resolve. */
  channelById: (salesChannelId: string) => Promise<ChannelLanguages | null>;
  /** The absolute address of a storefront page of a store, in a language (issue #3372). */
  storefrontPage: (salesChannelId: string | null, path: string, language: string) => Promise<string>;
  /** Where a send that did not happen is reported. */
  log: CartApprovalEmailLog;
}

/**
 * Who is told a cart waits for approval: the members whose role holds
 * `carts.approve` (`specs/170-organization-roles/` FR-033; the administrator
 * role among them) — active, not blocked, not anonymised — and never the buyer
 * who submitted it, even when their own role holds it: nobody decides on their
 * own cart (`CART_APPROVAL_SELF_APPROVE`).
 */
export async function approverRecipients(
  accounts: Pick<CustomerAccountReadPort, 'listByOrganization'>,
  permissions: Pick<OrganizationPermissionPort, 'rolesHolding'>,
  organizationId: string,
  submitterId: string,
): Promise<CustomerAccountRecord[]> {
  const [members, approverRoles] = await Promise.all([
    accounts.listByOrganization(organizationId, { activeOnly: true }),
    permissions.rolesHolding(organizationId, 'carts.approve'),
  ]);
  return members.filter(
    (member) =>
      approverRoles.includes(member.organizationRoleId) &&
      member.id !== submitterId &&
      member.blockedAt === null &&
      member.anonymizedAt === null &&
      member.email !== '',
  );
}

function displayName(account: CustomerAccountRecord | null): string {
  if (!account) return '';
  return [account.firstName, account.lastName].filter(Boolean).join(' ').trim() || account.email;
}

/**
 * The cart-approval e-mails (issue #651), as the {@link CartEmailDispatch}
 * `CartApprovalService` calls after each transition has been flushed:
 *
 * - **submitted** → every member of the buyer's Organization whose role holds
 *   `carts.approve`, one message each;
 * - **approved** → the buyer, naming who approved it;
 * - **rejected** → the buyer, with the reason.
 *
 * **Fire-and-forget, and audible.** A message that does not go out is named in
 * the log and never raised — one approver's mail server refusing does not
 * stop the next approver being told. The one thing it does not contain is
 * a module switched off, which is a presence answer about the capability and
 * not a failed message (`rethrowIfModuleDisabled`, issue #84): it is logged and
 * travels on, and `CartApprovalService.dispatch` absorbs it after the write.
 */
export function createCartApprovalEmailDispatch(deps: CartApprovalEmailDeps): CartEmailDispatch {
  const notSent = (
    context: { cartId: string; code: string; recipientId?: string },
    reason: CartApprovalEmailNotSentReason,
    error?: unknown,
  ): void => {
    deps.log('[carts] the cart approval e-mail was not sent', {
      ...context,
      reason,
      ...(error === undefined ? {} : { error: error instanceof Error ? error.message : String(error) }),
    });
  };

  /** What every message needs: the store, for its languages, and the Organization's name. */
  const scope = async (cart: Cart): Promise<{ channel: ChannelLanguages | null; organizationName: string }> => {
    const [channel, organization] = await Promise.all([
      cart.salesChannelId ? deps.channelById(cart.salesChannelId) : Promise.resolve(null),
      cart.organizationId ? deps.organizations.findById(cart.organizationId) : Promise.resolve(null),
    ]);
    return { channel, organizationName: organization?.name ?? '' };
  };

  const send = async (
    cart: Cart,
    code: string,
    recipient: CustomerAccountRecord,
    input: {
      channel: ChannelLanguages | null;
      messageId: string;
      /** The storefront page the button opens. */
      path: string;
      variables: Record<string, unknown>;
    },
  ): Promise<void> => {
    const context = { cartId: cart.id, code, recipientId: recipient.id };
    const sender = deps.sender();
    if (!sender) return notSent(context, 'no_sender');
    try {
      // Each recipient reads their own language while the store offers it (issue #3346).
      const language = accountMessageLanguage(input.channel, recipient.preferredLanguage);
      const url = await deps.storefrontPage(cart.salesChannelId ?? null, input.path, language);
      const outcome = await sender.send({
        code,
        salesChannelId: cart.salesChannelId ?? null,
        language,
        to: recipient.email,
        messageId: input.messageId,
        variables: { ...input.variables, cart: { id: cart.id, url } },
        meta: { kind: code, cartId: cart.id },
      });
      if (outcome.status !== 'sent') notSent(context, outcome.status);
    } catch (error) {
      if (error instanceof ModuleDisabledError) notSent(context, 'module_disabled', error);
      rethrowIfModuleDisabled(error);
      // Everything else is contained, and named: the transition is flushed and
      // must not be reported as failed because a mail server is away.
      notSent(context, 'failed', error);
    }
  };

  /** Resolution before any send — logged here, raised on for the service to absorb. */
  const resolving = async <T>(context: { cartId: string; code: string }, read: () => Promise<T>): Promise<T> => {
    try {
      return await read();
    } catch (error) {
      notSent(context, error instanceof ModuleDisabledError ? 'module_disabled' : 'failed', error);
      throw error;
    }
  };

  const toBuyer = async (
    cart: Cart,
    code: string,
    actorId: string,
    at: Date | null | undefined,
    variables: (actorName: string) => Record<string, unknown>,
  ): Promise<void> => {
    const context = { cartId: cart.id, code };
    const { buyer, actor, channel, organizationName } = await resolving(context, async () => {
      const [buyerRecord, actorRecord, facts] = await Promise.all([
        cart.customerAccountId ? deps.customerAccounts.findById(cart.customerAccountId) : Promise.resolve(null),
        deps.customerAccounts.findById(actorId),
        scope(cart),
      ]);
      return { buyer: buyerRecord, actor: actorRecord, ...facts };
    });
    if (!buyer || buyer.deletedAt !== null || buyer.anonymizedAt !== null || !buyer.email) {
      return notSent(context, 'no_recipient');
    }
    await send(cart, code, buyer, {
      channel,
      messageId: `${code}:${cart.id}:${(at ?? new Date()).getTime()}`,
      path: CART_PATH,
      variables: {
        ...variables(displayName(actor)),
        buyer: { name: displayName(buyer), email: buyer.email },
        organization: { name: organizationName },
      },
    });
  };

  return {
    async onSubmittedForApproval({ cart, submitter }): Promise<void> {
      const code = CART_APPROVAL_REQUESTED_EMAIL_CODE;
      const context = { cartId: cart.id, code };
      const { buyer, approvers, channel, organizationName } = await resolving(context, async () => {
        const [buyerRecord, approverRecords, facts] = await Promise.all([
          deps.customerAccounts.findById(submitter.customerAccountId),
          approverRecipients(
            deps.customerAccounts,
            deps.permissions,
            submitter.organizationId,
            submitter.customerAccountId,
          ),
          scope(cart),
        ]);
        return { buyer: buyerRecord, approvers: approverRecords, ...facts };
      });
      if (approvers.length === 0) return notSent(context, 'no_recipient');
      const submittedAt = (cart.submittedForApprovalAt ?? new Date()).getTime();
      for (const approver of approvers) {
        // One message per approver and per submission: a cart re-armed and
        // sent again is a new message, a retry of the same one is not.
        await send(cart, code, approver, {
          channel,
          messageId: `${code}:${cart.id}:${submittedAt}:${approver.id}`,
          path: organizationCartPath(cart.id),
          variables: {
            buyer: { name: displayName(buyer), email: buyer?.email ?? '' },
            organization: { name: organizationName },
          },
        });
      }
    },

    async onApproved({ cart, approver }): Promise<void> {
      await toBuyer(cart, CART_APPROVED_EMAIL_CODE, approver.customerAccountId, cart.approvedAt, (name) => ({
        approver: { name },
      }));
    },

    async onRejected({ cart, rejector, reason }): Promise<void> {
      await toBuyer(cart, CART_REJECTED_EMAIL_CODE, rejector.customerAccountId, cart.rejectedAt, (name) => ({
        rejector: { name },
        reason,
      }));
    },
  };
}
