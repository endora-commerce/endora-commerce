import { z } from 'zod';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CatalogReturnableReadPort, PersonalOrganizationReadPort, ReturnWithdrawalReadiness } from '@endora-commerce/contracts';
import { SalesChannel, type SettingsReadPort } from '@endora-commerce/platform/kernel';

/** `customers`' setting: whether a person may register without a company. */
const PRIVATE_REGISTRATION_SETTING = 'customers.allow_registration_without_organization';

export interface WithdrawalReadinessDeps {
  readonly emFactory: () => EntityManager;
  readonly settings: Pick<SettingsReadPort, 'get'>;
  readonly returnable: CatalogReturnableReadPort;
  readonly personalOrganizations: PersonalOrganizationReadPort;
}

/**
 * Whether private customers can order while no product is marked as returnable (issue #905). A
 * product is not returnable until somebody marks it, and a consumer withdraws from returnable
 * products only, so such a shop offers no withdrawal and nothing else says so.
 */
export async function withdrawalReadiness(deps: WithdrawalReadinessDeps): Promise<ReturnWithdrawalReadiness> {
  if (await deps.returnable.anyReturnable()) return { returnableProductsMissing: false };
  return { returnableProductsMissing: await sellsToPrivateCustomers(deps) };
}

/** An account exists, or an active channel lets one be opened. */
async function sellsToPrivateCustomers(deps: WithdrawalReadinessDeps): Promise<boolean> {
  if (await deps.personalOrganizations.anyExists()) return true;
  const channels = await deps.emFactory().find(SalesChannel, { active: true }, { fields: ['id'] });
  for (const { id } of channels) {
    // A setting that cannot be read allows nothing, as `customers` itself has it.
    if (await deps.settings.get(PRIVATE_REGISTRATION_SETTING, id, z.boolean()).catch(() => false)) return true;
  }
  return false;
}
