import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { parseCsv, rowsToRecords } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSubscriberAdminService } from './subscriber-admin.service.js';

/** An entity manager that answers `subscribers` to the subscriber read and records every filter. */
function fakeEm(subscribers: Array<Record<string, unknown>>): { em: EntityManager; filters: unknown[] } {
  const filters: unknown[] = [];
  const em = {
    find: async (entity: unknown, where: unknown) => {
      filters.push(where);
      return entity === NewsletterSubscriber ? subscribers : [];
    },
    count: async (_entity: unknown, where: unknown) => {
      filters.push(where);
      return subscribers.length;
    },
    findOne: async () => null,
  } as unknown as EntityManager;
  return { em, filters };
}

const SUBSCRIBER = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'ann@example.com',
  status: 'active',
  source: '=HYPERLINK("http://x","y")',
  consentAt: null,
  unsubscribedAt: null,
  unsubscribeReason: '-2+3+cmd|x',
  customFields: {},
  createdAt: new Date('2026-12-01T10:00:00.000Z'),
};

describe('NewsletterSubscriberAdminService.exportCsv — cells a spreadsheet would read as a formula', () => {
  it('prefixes a cell starting with =, +, - or @ with an apostrophe', async () => {
    const { em } = fakeEm([SUBSCRIBER]);
    const service = new NewsletterSubscriberAdminService(() => em, {} as CommandBus, { runningOf: async () => ({ owned: [], sameAddress: null }), verifiedBy: async () => null });
    const [, line] = (await service.exportCsv({})).split('\n');
    expect(line).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(line).toContain(`,'-2+3+cmd|x,`);
    expect(line!.startsWith('ann@example.com,active,,')).toBe(true);
  });
});

describe('NewsletterSubscriberAdminService.exportCsv — the byte order mark (issue #3046)', () => {
  it('writes one at the start of the file, and the first column keeps its name when the file is read back', async () => {
    const { em } = fakeEm([SUBSCRIBER]);
    const service = new NewsletterSubscriberAdminService(() => em, {} as CommandBus, { runningOf: async () => ({ owned: [], sameAddress: null }), verifiedBy: async () => null });
    const csv = await service.exportCsv({});
    expect(csv.startsWith('\uFEFFemail,')).toBe(true);
    expect(csv.lastIndexOf('\uFEFF')).toBe(0);
    expect(rowsToRecords(parseCsv(csv))[0]).toMatchObject({ email: 'ann@example.com', status: 'active' });
  });
});

describe('NewsletterSubscriberAdminService.list — the e-mail search', () => {
  it('matches % and _ literally', async () => {
    const { em, filters } = fakeEm([]);
    const service = new NewsletterSubscriberAdminService(() => em, {} as CommandBus, { runningOf: async () => ({ owned: [], sameAddress: null }), verifiedBy: async () => null });
    await service.list({ q: '50%_off', page: 1, pageSize: 20 } as never);
    expect(filters[0]).toMatchObject({ email: { $ilike: '%50\\%\\_off%' } });
  });
});
