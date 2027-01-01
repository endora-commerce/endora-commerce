import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  StaffAnnouncementReportFilter,
  StaffAnnouncementReportResponse,
} from '@endora-commerce/contracts';
import { announcementNotFound, assertAnnouncementId } from '../commands/shared.js';
import { isActiveAccount } from '../domain/audience.js';
import { buildReport, type ReportAccount } from '../domain/report.js';
import { StaffAnnouncementRecipient } from '../entities/staff-announcement-recipient.entity.js';
import { StaffAnnouncement } from '../entities/staff-announcement.entity.js';
import type { StaffAnnouncementsPorts } from '../ports.js';
import { displayNameOf } from './announcement-service.js';

export interface ReportServiceDeps {
  emFactory: () => EntityManager;
  ports: Pick<StaffAnnouncementsPorts, 'adminUsers'>;
}

/**
 * The read report (`contracts/admin-api.md` §2, FR-013–FR-015b, SC-004): one
 * recipient query, one `adminUserReadPort.findByIds` for the rows that still
 * name a person (deleted accounts included — the wider read), and
 * `domain/report.ts` for the rows and the totals. The filter applies after the
 * totals, so they always cover every row (FR-014). A draft has no report: 404.
 */
export class ReportService {
  constructor(private readonly deps: ReportServiceDeps) {}

  async report(id: string, filter: StaffAnnouncementReportFilter): Promise<StaffAnnouncementReportResponse> {
    assertAnnouncementId(id);
    const em = this.deps.emFactory();
    const announcement = await em.findOne(StaffAnnouncement, { id });
    if (!announcement || announcement.status === 'draft') throw announcementNotFound();
    const status = announcement.status;

    const recipients = await em.find(StaffAnnouncementRecipient, { announcementId: id });
    const personIds = recipients.flatMap((r) => (r.erasedAt == null && r.adminUserId ? [r.adminUserId] : []));
    const accounts = personIds.length > 0 ? await this.deps.ports.adminUsers.findByIds(personIds) : [];
    const byId = new Map<string, ReportAccount>(
      accounts.map((account) => [account.id, { name: displayNameOf(account), active: isActiveAccount(account) }]),
    );

    const { totals, rows } = buildReport(
      { status, requiresAcknowledgement: announcement.requiresAcknowledgement },
      recipients.map((r) => ({
        id: r.id,
        adminUserId: r.adminUserId,
        roleIdAtPublication: r.roleIdAtPublication ?? null,
        roleNameAtPublication: r.roleNameAtPublication ?? null,
        firstReadAt: r.firstReadAt ?? null,
        acknowledgedAt: r.acknowledgedAt ?? null,
        inactiveAtWithdrawal: r.inactiveAtWithdrawal ?? null,
        erasedAt: r.erasedAt ?? null,
      })),
      byId,
      filter,
    );
    return {
      announcement: {
        id: announcement.id,
        title: announcement.title,
        status,
        requiresAcknowledgement: announcement.requiresAcknowledgement,
        publishedAt: (announcement.publishedAt as Date).toISOString(),
        withdrawnAt: announcement.withdrawnAt?.toISOString() ?? null,
      },
      totals,
      rows,
    };
  }
}
