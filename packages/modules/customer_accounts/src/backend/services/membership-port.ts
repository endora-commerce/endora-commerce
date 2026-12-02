import type { MembershipChangeInput, MembershipDetachCommandInput, MembershipPort } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import {
  makeChangeOrganizationCommand,
  toMembershipChangeResult,
  type ChangeOrganizationCommandDeps,
} from '../commands/customer-account-change-organization.command.js';

/**
 * `membershipPort` (`specs/191-membership-join-requests/contracts/membership-port.md`
 * §2): the move, the D-178 detach and the same as a Command, each one run of
 * `customer_account.organization.change` (modes `move`, `merge` — spec 192 —
 * and `detach_to_personal`). No permission is checked: the caller is the gate.
 */
export function createMembershipPort(
  deps: ChangeOrganizationCommandDeps & { readonly commandBus: () => Pick<CommandBus, 'run'> },
): MembershipPort {
  const command = (input: MembershipChangeInput | MembershipDetachCommandInput) => makeChangeOrganizationCommand(deps, input);
  return {
    async changeOrganization(input) {
      return toMembershipChangeResult(await deps.commandBus().run(command(input)));
    },
    async detachToPersonal(input) {
      return toMembershipChangeResult(await deps.commandBus().run(command({ ...input, mode: 'detach_to_personal' })));
    },
    changeCommand: command,
  };
}
