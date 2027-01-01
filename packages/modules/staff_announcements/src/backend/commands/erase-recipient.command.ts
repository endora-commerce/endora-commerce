import { STAFF_ANNOUNCEMENT_SUBJECT_TYPE } from '@endora-commerce/contracts';
import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import type { StaffAnnouncementsPorts } from '../ports.js';
import { STAFF_ANNOUNCEMENTS_MODULE_ID } from './publish.command.js';

/** The erasure's action, as the manifest's `erasureActions` lists it. */
export const STAFF_ANNOUNCEMENT_ERASE_FOR_ADMIN_USER_ACTION = 'staff_announcement.recipient.erase_for_admin_user';

export interface EraseRecipientResult {
  readonly erasedRecipientRows: number;
  readonly removedBellEntries: number;
}

/**
 * `staff_announcement.recipient.erase_for_admin_user` (FR-010, FR-015b,
 * research R-10). For every recipient row of the administrator, on every
 * announcement whatever its status: the person, their read and
 * acknowledgement dates and their role at publication are set to null and
 * `erased_at` is set, so the row stays counted — as a former staff member — and
 * names nobody. Their announcement bell entries go in the same transaction.
 * The announcements' authorship, publisher and withdrawer ids are not touched.
 *
 * **The audit log is out of scope (owner ruling H3, research R-8, R-10).** The
 * erasure covers this module's recipient table only. The platform audit log
 * keeps the person's `staff_announcement.recipient.open` and
 * `staff_announcement.recipient.acknowledge` entries under the audit log's own
 * retention; this Command neither deletes nor rewrites them.
 *
 * Filed under the person (`objectType` `admin_user`); the entry holds counts
 * only. Nothing to erase, no entry (`skipAudit`).
 *
 * **A declared erasure** (`specs/189-command-middleware/` D-296.13): the
 * manifest lists it in `erasureActions` and it carries `erasure`, the grant
 * this module received from `ctx.erasureGrant`; the bus runs it only with that
 * grant. No trigger starts it in v1 (FR-010) — no route, no CLI command, no
 * subscriber; `services/erasure-service.ts` is the one caller.
 */
export function makeEraseRecipientCommand(
  input: { adminUserId: string; readonly erasure: ErasureGrant },
  ports: Pick<StaffAnnouncementsPorts, 'bell'>,
): Command<EraseRecipientResult> {
  return {
    action: STAFF_ANNOUNCEMENT_ERASE_FOR_ADMIN_USER_ACTION,
    objectType: 'admin_user',
    objectId: input.adminUserId,
    erasure: input.erasure,
    run: async ({ em }) => {
      const erased = await em.execute<Array<{ id: string }>>(
        `update "staff_announcement_recipients"
            set "admin_user_id" = null, "first_read_at" = null, "acknowledged_at" = null,
                "role_id_at_publication" = null, "role_name_at_publication" = null, "erased_at" = now()
          where "admin_user_id" = ? returning "id"`,
        [input.adminUserId],
      );
      const removedBellEntries = await ports.bell.removeBySubjectWithin(em, {
        subjectType: STAFF_ANNOUNCEMENT_SUBJECT_TYPE,
        targetAdminUserId: input.adminUserId,
        sourceModuleId: STAFF_ANNOUNCEMENTS_MODULE_ID,
      });
      const result: EraseRecipientResult = { erasedRecipientRows: erased.length, removedBellEntries };
      if (erased.length === 0 && removedBellEntries === 0) return { result, skipAudit: true };
      return { result, before: null, after: { ...result } };
    },
  };
}
