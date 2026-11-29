import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandContext } from '@endora-commerce/platform/commands';
import type { Organization } from '../entities/organization.entity.js';
import type { ProvisionPersonalOrganizationInput } from '../commands/provision-personal-organization.command.js';
import type { PersonalOrganizationService } from './personal-organization-service.js';

/**
 * **Test-only, module-local** (`specs/193-admin-form-extensions/` D-300.34):
 * the body of `organization.personal.provision` run on a stand-in `em`, as a
 * child Command runs it — for the co-located tests that exercise the write
 * itself (idempotency, the account link, the channel binding).
 *
 * It is not a method of the service, it is excluded from the package's emit
 * (`tsconfig.build.json`), and no barrel exports it: off the bus there is no
 * rule check and no audit, so no production path may write this way.
 */
export async function provisionOnEm(
  service: PersonalOrganizationService,
  em: EntityManager,
  input: ProvisionPersonalOrganizationInput,
): Promise<Organization> {
  return (await service.provisionCommand(input, { child: true }).run({ em } as CommandContext)).result;
}
