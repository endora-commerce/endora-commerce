import { z } from 'zod';
import type { OrderReturnContext, OrganizationDetailsPort } from '@endora-commerce/contracts';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { RETURNS_SETTING_CODES } from '../../manifest.js';
import { classifyConsumerWithdrawal } from '../domain/consumer-withdrawal.js';
import { withdrawalPeriod, withdrawalPeriodAnchor } from '../domain/withdrawal-period.js';

/** Default free-return window when the setting cannot be resolved (manifest default). */
const DEFAULT_FREE_RETURN_DAYS = 14;

/** `returns.free_return_days` of a sales channel; the manifest default when it cannot be read. */
export function createFreeReturnDaysResolver(settings: Pick<SettingsReadPort, 'get'>): (salesChannelId: string) => Promise<number> {
  return async (salesChannelId) => {
    try {
      return await settings.get(RETURNS_SETTING_CODES.FREE_RETURN_DAYS, salesChannelId, z.number());
    } catch {
      return DEFAULT_FREE_RETURN_DAYS;
    }
  };
}

/**
 * `specs/177-tax-id-scope/` FR-040 — whether the order's organization was a
 * consumer when the order was placed: personal now, or personal until a
 * conversion to a company that came after the order. The withdrawal right
 * follows the order, not the organization's current kind.
 */
export function organizationWasConsumerAt(
  organization: { isPersonal: boolean; convertedToCompanyAt?: Date | null } | null | undefined,
  placedAt: Date,
): boolean {
  if (!organization) return false;
  if (organization.isPersonal) return true;
  const convertedAt = organization.convertedToCompanyAt;
  return convertedAt != null && placedAt.getTime() < new Date(convertedAt).getTime();
}

export interface WithdrawalClassifierDeps {
  readonly organizationDetails: Pick<OrganizationDetailsPort, 'findById'>;
  readonly resolveFreeReturnDays: (salesChannelId: string) => Promise<number>;
  readonly resolveTimeZone: (salesChannelId: string) => Promise<string>;
}

/** Whether a case of `kind`, filed `at` against the order, is a consumer's withdrawal (issue #905, design §2). */
export async function isConsumerWithdrawal(
  deps: WithdrawalClassifierDeps,
  kind: 'return' | 'complaint',
  ctx: OrderReturnContext,
  at: Date,
): Promise<boolean> {
  if (kind !== 'return' || !ctx.organizationId) return false;
  const organization = await deps.organizationDetails.findById(ctx.organizationId);
  // A consumer when the order was placed — also after a later conversion (FR-040).
  if (!organizationWasConsumerAt(organization, ctx.placedAt)) return false;
  const [freeReturnDays, timeZone] = await Promise.all([
    deps.resolveFreeReturnDays(ctx.salesChannelId),
    deps.resolveTimeZone(ctx.salesChannelId),
  ]);
  return classifyConsumerWithdrawal({
    kind,
    organizationIsPersonal: true,
    period: withdrawalPeriod(withdrawalPeriodAnchor(ctx), { timeZone, freeReturnDays }),
    submittedAt: at,
  });
}
