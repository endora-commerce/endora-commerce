import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CatalogStorefrontLinkPort, TemplateEmailPort } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { createMinimumProduct, minimumFixtureRun, type MinimumProductFixture } from '../../helpers/order-minimum-fixture.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { resetEmailContents } from '../../helpers/shared-rows.js';

/**
 * Issue #3269 — an e-mail's links to a product and a category open the page of the message's sales
 * channel: its shop's address, its language prefix and its URL key. They were the Global key on the
 * address the admin panel was built with.
 */

const ADMIN = { b2b_session: 'stub-admin-session', b2b_admin_session: 'stub-admin-session' };

describe('product and category links in an e-mail (issue #3269)', () => {
  let h: BackendServerHandle;
  let pl: SalesChannel;
  let en: SalesChannel;
  let product: MinimumProductFixture;
  let elsewhere: MinimumProductFixture;
  let categoryId: string;
  const run = minimumFixtureRun().toLowerCase();
  const sent: Array<{ to: string; text?: string; html?: string }> = [];

  const PL_PRODUCT = `https://pl.example.test/shop/pl/p/wiertarka-${run}`;
  const PL_CATEGORY = `https://pl.example.test/shop/pl/c/narzedzia-${run}`;
  const EN_PRODUCT = `https://en.example.test/p/m3269-${run}`;

  beforeAll(async () => {
    h = await setupBackendServer({
      organizationsMailer: {
        send: async (message: { to: string; text?: string; html?: string }) => {
          sent.push(message);
          return { status: 'sent' as const };
        },
      } as never,
    });
    const em = h.em();
    const create = (suffix: string, defaultLanguage: string, prefixDefaultLanguage: boolean) =>
      em.create(SalesChannel, {
        code: `mail_${suffix}_${run}`,
        name: { 'en-US': suffix, 'pl-PL': suffix },
        defaultLanguage,
        languages: ['pl-PL', 'en-US'],
        defaultCurrency: 'PLN',
        currencies: ['PLN'],
        prefixDefaultLanguage,
      });
    [pl, en] = [create('pl', 'pl-PL', true), create('en', 'en-US', false)];
    await em.persist([pl, en]).flush();
    await h.salesChannels.cache.invalidateAll();
    for (const [channel, address] of [[pl, 'https://pl.example.test/shop/'], [en, 'https://en.example.test']] as const) {
      await h.settings.adminService.setValueForSubset('sales_channels.storefront_url', [channel.code], address, null, { actorAdminUserId: null });
    }
    product = await createMinimumProduct(em, { sku: `M3269-${run}`, nameEn: 'Drill', namePl: 'Wiertarka', channelIds: [pl.id, en.id] });
    elsewhere = await createMinimumProduct(em, { sku: `N3269-${run}`, nameEn: 'Saw', namePl: 'Piła', channelIds: [en.id] });
    categoryId = randomUUID();
    const db = em.getConnection();
    await db.execute(
      `insert into categories (id, name, slug, sort_order, is_active, custom_field_values, created_at, updated_at)
       values (?, '{"en-US":"Tools"}'::jsonb, ?, 0, true, '{}'::jsonb, now(), now())`,
      [categoryId, `tools-${run}`],
    );
    for (const id of [pl.id, en.id]) await db.execute('insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)', [id, categoryId]);
    await db.execute(
      `insert into product_url_keys (id, product_id, language_code, sales_channel_id, key, created_at, updated_at) values (?, ?, 'pl-PL', ?, ?, now(), now())`,
      [randomUUID(), product.id, pl.id, `wiertarka-${run}`],
    );
    await db.execute(
      `insert into category_url_keys (id, category_id, language_code, sales_channel_id, key, created_at, updated_at) values (?, ?, 'pl-PL', ?, ?, now(), now())`,
      [randomUUID(), categoryId, pl.id, `narzedzia-${run}`],
    );
  }, 60_000);
  afterAll(async () => {
    await resetEmailContents(h.em()); // later files read the stored content (issue #3449)
    await teardownBackendServer(h);
  });

  /** As the builder saved it before the change: every link is the Global key on the admin's shop address. */
  const content = () => ({
    root: { props: {} },
    content: [
      { type: 'catalog.EmailProductCard', props: { id: 'a', productId: product.id, productSlug: `m3269-${run}`, title: 'Drill', ctaLabel: 'View', href: `http://localhost:3000/p/m3269-${run}` } },
      { type: 'catalog.EmailProductGrid', props: { id: 'b', items: [{ productId: elsewhere.id, productSlug: `n3269-${run}`, title: 'Saw', href: `http://localhost:3000/p/n3269-${run}` }] } },
      { type: 'catalog.EmailCategoryGrid', props: { id: 'c', items: [{ categoryId, categorySlug: `tools-${run}`, title: 'Tools', href: `http://localhost:3000/c/tools-${run}` }] } },
    ],
    zones: {},
  });
  const post = async (url: string, payload: object) => {
    const res = await h.app.inject({ method: 'POST', url, cookies: ADMIN, payload });
    expect(res.statusCode, res.body).toBeLessThan(300);
    return (res.json() as { data: { id: string; version: number; html: string; text: string } }).data;
  };

  it('a transactional e-mail links to the pages of its channel, in its language', async () => {
    const preview = (salesChannelId: string, language: string) =>
      post('/api/v1/admin/transactional-emails/order_confirmation/preview', { salesChannelId, language, draftSubject: 's', draftContent: content() });
    const polish = await preview(pl.id, 'pl-PL');
    for (const part of [polish.html, polish.text]) {
      expect(part).toContain(PL_PRODUCT);
      expect(part).toContain(PL_CATEGORY);
      expect(part).not.toContain('localhost:3000/');
      // The channel does not carry it: named, and not linked.
      expect(part).toContain('Saw');
      expect(part).not.toContain(`n3269-${run}`);
    }
    const english = await preview(en.id, 'en-US');
    expect(english.html).toContain(EN_PRODUCT);
    expect(english.html).toContain(`https://en.example.test/p/n3269-${run}`);
    expect(english.html).toContain(`https://en.example.test/c/tools-${run}`);
  });

  it('the message that is sent carries them, from a block it embeds too', async () => {
    const saved = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/transactional-emails/order_confirmation/content?language=pl-PL&salesChannelId=${pl.id}`,
      cookies: ADMIN,
      payload: { subject: 'Zamówienie', content: { root: { props: {} }, content: [{ type: 'transactional_emails.EmailInsertBlock', props: { id: 'e', code: `promo-${run}` } }], zones: {} } },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const { id, version } = await post('/api/v1/admin/transactional-emails/blocks', { code: `promo-${run}`, name: 'Promo', languages: ['pl-PL'] });
    const block = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/transactional-emails/blocks/${id}/content/pl-PL`,
      cookies: ADMIN,
      payload: { content: content(), expectedVersion: version },
    });
    expect(block.statusCode, block.body).toBe(200);
    const to = `mail-${run}@example.test`;
    await h.container.resolve<TemplateEmailPort>('templateEmailPort').trySend({
      code: 'order_confirmation', to, variables: {}, messageId: randomUUID(), salesChannelId: pl.id, language: 'pl-PL',
    } as never);
    expect(sent.find((message) => message.to === to)?.html).toContain(PL_PRODUCT);
  });

  it('a campaign links to the shop of its channel', async () => {
    const { id } = await post('/api/v1/admin/newsletter/campaigns', {
      name: `Links ${run}`, salesChannelId: pl.id, language: 'pl-PL', subject: 's', content: content(), targetType: 'all', trackingEnabled: false,
    });
    expect((await post(`/api/v1/admin/newsletter/campaigns/${id}/preview`, {})).html).toContain(PL_PRODUCT);
  });

  it('an unknown channel reads as the default one, and an id that is none is left out', async () => {
    const port = h.container.resolve<CatalogStorefrontLinkPort>('catalogStorefrontLinkPort');
    const ask = (salesChannelId: string | null) =>
      port.links({ productIds: ['not-an-id', randomUUID()], categoryIds: [categoryId], salesChannelId, language: 'de-DE' });
    expect(await ask(randomUUID())).toEqual(await ask(null));
    expect((await ask(pl.id)).products.size).toBe(0);
    // A language the channel does not offer reads as its default one.
    expect((await ask(pl.id)).categories.get(categoryId)).toBe(PL_CATEGORY);
  });
});
