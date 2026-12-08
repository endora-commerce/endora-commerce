import {
  OutboundDestinationRefusedError,
  resolveOutboundHost,
  type OutboundGuardOptions,
  type OutboundResolvedAddress,
} from '@endora-commerce/platform/http';
import { FeedDeliveryError } from './delivery-adapter.interface.js';

/**
 * The address a file transport (FTP, SFTP) connects to, judged by the
 * platform's outbound guard: the host is resolved once, **every** answer must
 * be public or allow-listed, and the adapter connects to the returned address
 * rather than to the name, so a second resolution cannot send the connection
 * somewhere the check did not look.
 *
 * A refusal says only that the destination is not allowed — what an internal
 * name resolves to is not written into a delivery attempt an operator reads.
 */

/** The message of a `target_refused` failure raised by the outbound guard. */
export const DESTINATION_NOT_ALLOWED_MESSAGE = 'The destination is not allowed.';

export async function resolveDeliveryHost(
  host: string,
  destination: Omit<OutboundGuardOptions, 'schemes'>,
): Promise<OutboundResolvedAddress> {
  let answers: readonly OutboundResolvedAddress[];
  try {
    answers = await resolveOutboundHost(host, destination);
  } catch (err) {
    if (!(err instanceof OutboundDestinationRefusedError)) throw err;
    if (err.reason === 'unresolved') {
      throw new FeedDeliveryError('connection_failed', `The host "${host}" could not be resolved.`);
    }
    throw new FeedDeliveryError('target_refused', DESTINATION_NOT_ALLOWED_MESSAGE);
  }
  const first = answers[0];
  if (!first) throw new FeedDeliveryError('connection_failed', `The host "${host}" could not be resolved.`);
  return first;
}

/** True when `host` is already an address, which TLS cannot use as a server name. */
export function isAddressLiteral(host: string, resolved: OutboundResolvedAddress): boolean {
  return host.replace(/^\[|\]$/g, '').toLowerCase() === resolved.address.toLowerCase();
}
