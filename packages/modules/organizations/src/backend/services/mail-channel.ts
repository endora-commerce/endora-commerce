import type { Organization } from '../entities/organization.entity.js';

/**
 * The sales channel an e-mail to a customer is written on when no request names
 * one: the channel their Organization registered on, while it is still
 * connected to it and the channel is active; otherwise `null`, the default
 * channel. An Organization whose registration recorded none uses its only
 * channel, and with several the default one.
 */
export function ownMailChannelId(
  organization: Pick<Organization, 'registeredSalesChannelId'>,
  connected: ReadonlyArray<{ readonly id: string; readonly active: boolean }>,
): string | null {
  const own = organization.registeredSalesChannelId ?? (connected.length === 1 ? connected[0]!.id : null);
  return connected.find((channel) => channel.id === own && channel.active)?.id ?? null;
}
