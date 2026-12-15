import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  STAFF_ANNOUNCEMENTS_SETTING_CODES,
  staffAnnouncementFormDefaultsSchema,
  type AdminUserRecord,
  type StaffAnnouncementAudienceOptions,
  type StaffAnnouncementCreateBody,
  type StaffAnnouncementDetail,
  type StaffAnnouncementFormDefaults,
  type StaffAnnouncementPerson,
  type StaffAnnouncementPublishBody,
  type StaffAnnouncementUpdateBody,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { makeCreateAnnouncementCommand } from '../commands/create.command.js';
import { makePublishAnnouncementCommand } from '../commands/publish.command.js';
import { announcementNotFound, loadAudience, toAudienceEntry } from '../commands/shared.js';
import { makeUpdateAnnouncementCommand } from '../commands/update.command.js';
import { isActiveAccount } from '../domain/audience.js';
import { StaffAnnouncement } from '../entities/staff-announcement.entity.js';
import type { StaffAnnouncementsPorts } from '../ports.js';

export interface AnnouncementServiceDeps {
  emFactory: () => EntityManager;
  commandBus: Pick<CommandBus, 'run'>;
  ports: StaffAnnouncementsPorts;
}

/** An administrator's display name: first and last name, else the e-mail. */
export function displayNameOf(account: Pick<AdminUserRecord, 'firstName' | 'lastName' | 'email'>): string {
  const name = `${account.firstName ?? ''} ${account.lastName ?? ''}`.trim();
  return name === '' ? account.email : name;
}

/** The setting is a boolean; this is its schema, borrowed from the contracts' response shape. */
const ACKNOWLEDGEMENT_DEFAULT_SCHEMA = staffAnnouncementFormDefaultsSchema.shape.requiresAcknowledgement;

/**
 * The management side of staff announcements (`contracts/admin-api.md` §1):
 * every write is a Command on the bus (Principle XIII); reads answer live
 * names through one `adminUserReadPort.findByIds` per response. Reading an
 * announcement here never records a read (FR-006).
 */
export class AnnouncementService {
  constructor(private readonly deps: AnnouncementServiceDeps) {}

  /** `staff_announcements.acknowledgement_required_default`, read live (FR-012, US4). */
  async formDefaults(): Promise<StaffAnnouncementFormDefaults> {
    const requiresAcknowledgement = await this.deps.ports.settings.get(
      STAFF_ANNOUNCEMENTS_SETTING_CODES.ACKNOWLEDGEMENT_REQUIRED_DEFAULT,
      null,
      ACKNOWLEDGEMENT_DEFAULT_SCHEMA,
    );
    return { requiresAcknowledgement };
  }

  /** Everyone and every role with how many active accounts each reaches now. */
  async audienceOptions(): Promise<StaffAnnouncementAudienceOptions> {
    const [roles, accounts] = await Promise.all([
      this.deps.ports.adminRoles.list(),
      this.deps.ports.adminUsers.listAll({ activeOnly: true }),
    ]);
    const active = accounts.filter(isActiveAccount);
    const perRole = new Map<string, number>();
    for (const account of active) {
      if (account.adminRoleId) perRole.set(account.adminRoleId, (perRole.get(account.adminRoleId) ?? 0) + 1);
    }
    return {
      everyone: { activeMemberCount: active.length },
      roles: roles
        .map((role) => ({ id: role.id, name: role.name, activeMemberCount: perRole.get(role.id) ?? 0 }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  async create(body: StaffAnnouncementCreateBody): Promise<StaffAnnouncementDetail> {
    const requiresAcknowledgement =
      body.requiresAcknowledgement ?? (await this.formDefaults()).requiresAcknowledgement;
    const created = await this.deps.commandBus.run(
      makeCreateAnnouncementCommand({
        id: randomUUID(),
        title: body.title ?? '',
        body: body.body ?? '',
        audience: body.audience ?? [],
        requiresAcknowledgement,
      }),
    );
    return this.get(created.id);
  }

  async update(id: string, body: StaffAnnouncementUpdateBody): Promise<StaffAnnouncementDetail> {
    await this.deps.commandBus.run(makeUpdateAnnouncementCommand({ id, ...body }));
    return this.get(id);
  }

  async publish(id: string, body: StaffAnnouncementPublishBody): Promise<StaffAnnouncementDetail> {
    await this.deps.commandBus.run(
      makePublishAnnouncementCommand({ id, expectedVersion: body.expectedVersion }, this.deps.ports),
    );
    return this.get(id);
  }

  async get(id: string): Promise<StaffAnnouncementDetail> {
    const em = this.deps.emFactory();
    const announcement = await em.findOne(StaffAnnouncement, { id });
    if (!announcement) throw announcementNotFound();
    const audience = (await loadAudience(em, id)).map(toAudienceEntry);
    const person = await this.people([
      announcement.authorAdminUserId,
      announcement.publishedByAdminUserId ?? null,
      announcement.withdrawnByAdminUserId ?? null,
    ]);
    return {
      id: announcement.id,
      title: announcement.title,
      body: announcement.body,
      status: announcement.status,
      requiresAcknowledgement: announcement.requiresAcknowledgement,
      version: announcement.version,
      author: person(announcement.authorAdminUserId) as StaffAnnouncementPerson,
      audience,
      recipientCount: announcement.recipientCount ?? null,
      publishedAt: announcement.publishedAt?.toISOString() ?? null,
      publishedBy: person(announcement.publishedByAdminUserId ?? null),
      withdrawnAt: announcement.withdrawnAt?.toISOString() ?? null,
      withdrawnBy: person(announcement.withdrawnByAdminUserId ?? null),
      createdAt: announcement.createdAt.toISOString(),
      updatedAt: announcement.updatedAt.toISOString(),
    };
  }

  /** Live names for `ids` in one read; a person who no longer resolves keeps the id with a `null` name. */
  private async people(
    ids: ReadonlyArray<string | null>,
  ): Promise<(id: string | null) => StaffAnnouncementPerson | null> {
    const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
    const accounts = wanted.length > 0 ? await this.deps.ports.adminUsers.findByIds(wanted) : [];
    const names = new Map(accounts.map((account) => [account.id, displayNameOf(account)]));
    return (id) => (id === null ? null : { id, name: names.get(id) ?? null });
  }
}
