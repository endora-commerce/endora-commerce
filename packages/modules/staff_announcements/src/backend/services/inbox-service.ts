import type {
  MyStaffAnnouncementOpenResponse,
  StaffAnnouncementAcknowledgeResponse,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { makeAcknowledgeAnnouncementCommand } from '../commands/acknowledge.command.js';
import { makeOpenAnnouncementCommand } from '../commands/open.command.js';
import type { StaffAnnouncementsPorts } from '../ports.js';
import { displayNameOf } from './announcement-service.js';

export interface InboxServiceDeps {
  commandBus: Pick<CommandBus, 'run'>;
  ports: StaffAnnouncementsPorts;
}

/**
 * The recipient side (`contracts/admin-api.md` §3): every call answers only for
 * the caller's own recipient row (FR-005, FR-006). The lookup is made inside
 * each Command, without a status filter, and the Command decides by the
 * announcement's status (tasks.md T038): a withdrawn one is 404 on `open` and
 * 409 `STAFF_ANNOUNCEMENT_WITHDRAWN` on `acknowledge`; no row is 404 for both.
 */
export class InboxService {
  constructor(private readonly deps: InboxServiceDeps) {}

  async open(announcementId: string): Promise<MyStaffAnnouncementOpenResponse> {
    const opened = await this.deps.commandBus.run(makeOpenAnnouncementCommand(announcementId, this.deps.ports));
    const { announcement } = opened;
    const [author] = await this.deps.ports.adminUsers.findByIds([announcement.authorAdminUserId]);
    return {
      id: announcement.id,
      title: announcement.title,
      body: announcement.body,
      publishedAt: (announcement.publishedAt as Date).toISOString(),
      requiresAcknowledgement: announcement.requiresAcknowledgement,
      author: { id: announcement.authorAdminUserId, name: author ? displayNameOf(author) : null },
      firstReadAt: opened.firstReadAt.toISOString(),
      acknowledgedAt: opened.acknowledgedAt?.toISOString() ?? null,
    };
  }

  async acknowledge(announcementId: string): Promise<StaffAnnouncementAcknowledgeResponse> {
    const acknowledged = await this.deps.commandBus.run(
      makeAcknowledgeAnnouncementCommand(announcementId, this.deps.ports),
    );
    return {
      firstReadAt: acknowledged.firstReadAt.toISOString(),
      acknowledgedAt: acknowledged.acknowledgedAt.toISOString(),
    };
  }
}
