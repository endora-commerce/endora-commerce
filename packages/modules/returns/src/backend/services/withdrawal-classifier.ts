import { z } from 'zod';
import type { OrderReturnContext, OrganizationDetailsPort } from '@endora-commerce/contracts';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { RETURNS_SETTING_CODES } from '../../manifest.js';
import { classifyConsumerWithdrawal } from '../domain/consumer-withdrawal.js';
import { withdrawalPeriod, withdrawalPeriodAnchor, type WithdrawalPeriod } from '../domain/withdrawal-period.js';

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

/** What the order says of the consumer's right to withdraw. */
export interface WithdrawalBasis {
  /** The Organization was a consumer when the order was placed, also after a later conversion (FR-040). */
  readonly wasConsumer: boolean;
  readonly period: WithdrawalPeriod;
}

export async function withdrawalBasisOf(deps: WithdrawalClassifierDeps, ctx: OrderReturnContext): Promise<WithdrawalBasis> {
  const [organization, freeReturnDays, timeZone] = await Promise.all([
    ctx.organizationId ? deps.organizationDetails.findById(ctx.organizationId) : Promise.resolve(null),
    deps.resolveFreeReturnDays(ctx.salesChannelId),
    deps.resolveTimeZone(ctx.salesChannelId),
  ]);
  return {
    wasConsumer: organizationWasConsumerAt(organization, ctx.placedAt),
    period: withdrawalPeriod(withdrawalPeriodAnchor(ctx), { timeZone, freeReturnDays }),
  };
}

/** Whether a case of `kind` filed at `at` is a consumer withdrawal (issue #905, design §2). */
export function isConsumerWithdrawal(kind: 'return' | 'complaint', basis: WithdrawalBasis, at: Date): boolean {
  return classifyConsumerWithdrawal({
    kind,
    organizationIsPersonal: basis.wasConsumer,
    period: basis.period,
    submittedAt: at,
  });
}
