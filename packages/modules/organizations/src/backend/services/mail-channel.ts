import type { Organization } from '../entities/organization.entity.js';

/**
 * The sales channel an e-mail to a customer is written on when no request names
 * one: the channel their Organization registered on, while it is still
 * connected to it and the channel is active; otherwise the only active channel
 * it is connected to; otherwise `null`, the default channel.
 */
export function ownMailChannelId(
  organization: Pick<Organization, 'registeredSalesChannelId'>,
  connected: ReadonlyArray<{ readonly id: string; readonly active: boolean }>,
): string | null {
  const active = connected.filter((channel) => channel.active);
  const registered = active.find((channel) => channel.id === organization.registeredSalesChannelId);
  return (registered ?? (active.length === 1 ? active[0]! : null))?.id ?? null;
}
