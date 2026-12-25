import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import type { LanguageRecord } from '@endora-commerce/contracts';
import { EventBus } from '@endora-commerce/platform/events';
import { DefaultChannelReconciler } from '@endora-commerce/platform/composition';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { SalesChannelMembershipService } from '../../../src/kernel/sales-channels/sales-channel-membership.service.js';
import { NewsletterConsentCatalog } from '../../../../packages/modules/newsletter/src/backend/services/consent-catalog.service.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/196-newsletter-consents/` T016 — the applicable set is narrowed by
 * the platform's membership accessor over the real bridge (Principle XII,
 * US2-4): a definition bound to channel A is offered on A and not on B, an
 * unbound one on both, and a request with no explicit channel is answered for
 * the system-default channel.
 */

const TEXT = '{"en-US":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"T"}]}]}}';

describe('newsletter consent channel scope (T016)', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await setupTestDb();
  });

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    await db.beginTx();
  });

  afterEach(async () => {
    await db.rollbackTx();
  });

  async function channel(code: string): Promise<SalesChannel> {
    const em = db.em();
    const created = em.create(SalesChannel, {
      code,
      name: { en: code },
      defaultLanguage: 'en',
      defaultCurrency: 'EUR',
      languages: ['en'],
      currencies: ['EUR'],
      active: true,
      systemDefault: false,
      version: 1,
    });
    await em.persist(created).flush();
    return created;
  }

  async function definition(code: string, position: number): Promise<string> {
    const id = randomUUID();
    await db.em().execute(
      `insert into newsletter_consent_definitions
         (id, code, type, texts, required, active, position, version, created_at, updated_at)
       values (?, ?, 'privacy', ?::jsonb, true, true, ?, 1, now(), now())`,
      [id, code, TEXT, position],
    );
    return id;
  }

  function catalog(): { catalog: NewsletterConsentCatalog; membership: SalesChannelMembershipService } {
    const membership = new SalesChannelMembershipService(() => db.em(), new EventBus());
    const languages = { getDefault: async () => ({ code: 'en-US' }) as LanguageRecord };
    return { catalog: new NewsletterConsentCatalog({ emFactory: () => db.em(), membership, languages, privacyPolicyUrl: async () => null }), membership };
  }

  it('offers a channel-bound definition on its channel only, and an unbound one on every channel', async () => {
    const a = await channel('s196-scope-a');
    const b = await channel('s196-scope-b');
    const bound = await definition('s196_bound', 10);
    await definition('s196_unbound', 11);
    const { catalog: subject, membership } = catalog();
    await membership.replaceChannelsForEntity('newsletter-consent-definition', bound, [a.id]);

    const onA = (await subject.applicable(a.id)).map((d) => d.code);
    const onB = (await subject.applicable(b.id)).map((d) => d.code);
    expect(onA).toEqual(expect.arrayContaining(['s196_bound', 's196_unbound']));
    expect(onB).toContain('s196_unbound');
    expect(onB).not.toContain('s196_bound');

    const missingOnB = await subject.resolveSubmission({ channelId: b.id, language: 'en-US', codes: [], enforce: true });
    expect(missingOnB.missing).not.toContain('s196_bound');
    expect(missingOnB.missing).toContain('s196_unbound');
  });

  it('answers the system-default channel when the request names none', async () => {
    const em = db.em();
    await new DefaultChannelReconciler(() => em).run();
    const fallback = await em.findOneOrFail(SalesChannel, { systemDefault: true });
    const other = await channel('s196-scope-other');
    const bound = await definition('s196_default_only', 12);
    const { catalog: subject, membership } = catalog();
    await membership.replaceChannelsForEntity('newsletter-consent-definition', bound, [fallback.id]);

    expect((await subject.applicable(fallback.id)).map((d) => d.code)).toContain('s196_default_only');
    expect((await subject.applicable(other.id)).map((d) => d.code)).not.toContain('s196_default_only');
  });
});
