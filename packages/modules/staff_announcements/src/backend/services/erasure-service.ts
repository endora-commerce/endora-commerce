import type { CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  makeEraseRecipientCommand,
  type EraseRecipientResult,
} from '../commands/erase-recipient.command.js';
import type { StaffAnnouncementsPorts } from '../ports.js';

export const STAFF_ANNOUNCEMENT_ERASE_REASON = 'staff_announcements: erase an administrator’s recipient records';

export interface StaffAnnouncementErasureServiceDeps {
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly ports: Pick<StaffAnnouncementsPorts, 'bell'>;
  /**
   * The grant of `staff_announcement.recipient.erase_for_admin_user`, which
   * `registerModule` received from `ctx.erasureGrant`; without it the composed
   * bus refuses the Command `COMMAND_ERASURE_UNBOUND`.
   */
  readonly erasure: ErasureGrant;
}

/**
 * Erasure of one administrator's staff announcement records (FR-010, FR-015b,
 * research R-10). Runs the declared erasure Command under a system scope.
 *
 * **No trigger in v1** (owner ruling H1): nothing calls this — no route, no CLI
 * command, no subscriber. It exists so that a trigger can be added with the
 * deferred retention decision without redesign; the tests run it from the
 * composed container.
 */
export class StaffAnnouncementErasureService {
  constructor(private readonly deps: StaffAnnouncementErasureServiceDeps) {}

  async eraseForAdminUser(adminUserId: string): Promise<EraseRecipientResult> {
    return withSystemScope(STAFF_ANNOUNCEMENT_ERASE_REASON, () =>
      this.deps.commandBus.run(
        makeEraseRecipientCommand({ adminUserId, erasure: this.deps.erasure }, this.deps.ports),
      ),
    );
  }
}
