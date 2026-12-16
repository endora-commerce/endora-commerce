import { ERROR_CODES } from '@endora-commerce/contracts';
import type { CommandActor } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { QuoteRequestOperator } from '../commands/quote-request-admin-commands.js';

/**
 * Issue #1824 and spec 202 (security review 3a, WARN 3; block 9a-3, FR-095, D2, D3, P3) — who is
 * calling `quoteRequestCommandPort`, from the ambient Command actor. Every method of the port asks
 * this first, before it parses its input:
 *
 *  - an administrator, an impersonating one included (`actorAdminUserId` is then the real
 *    administrator), is that administrator, with the label the admin routes show;
 *  - an administrator's context with no id throws: it would otherwise reach the operator's line
 *    check as the system scope and quote lines outside the administrator's category;
 *  - a customer acting for themselves (not an impersonation) is refused `403 FORBIDDEN`, with no
 *    `details` — never read as the system. It is the port's own authorisation, not a visibility
 *    rule, so it holds whatever the state of `product_visibility_rules`, and nothing is read for it;
 *  - anything else — a worker under `withSystemScope`, an API key — is the named system.
 */
export async function commandPortOperator(
  actor: Pick<CommandActor, 'kind' | 'actorAdminUserId'>,
  roleLabelOf: (adminUserId: string) => Promise<string | null>,
): Promise<QuoteRequestOperator> {
  const adminUserId = actor.actorAdminUserId;
  if (adminUserId !== null) return { kind: 'admin', adminUserId, roleLabel: await roleLabelOf(adminUserId) };
  if (actor.kind === 'admin') {
    throw new Error('quote_requests: quoteRequestCommandPort was called by an administrator with no id, so the operator cannot be named.');
  }
  if (actor.kind === 'customer') {
    throw new HttpError(403, ERROR_CODES.FORBIDDEN, 'A customer cannot call the quote request command port.');
  }
  return { kind: 'system', adminUserId: null, roleLabel: 'System' };
}
