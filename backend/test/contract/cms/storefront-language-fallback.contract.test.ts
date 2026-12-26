import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { SalesChannel } from '@endora-commerce/platform/kernel';

describe('CMS storefront language fallback (T062)', () => {
  let h: BackendServerHandle;
  let channel: SalesChannel;
  const adminCookie = { b2b_session: 'stub-admin-session' };

  beforeAll(async () => {
    h = await setupBackendServer({ seed: 'none' });
    const em = h.em();
    channel = em.create(SalesChannel, {
      code: `fallback-pl-${Date.now()}`,
      name: { 'pl-PL': 'Fallback PL' },
      languages: ['pl-PL', 'en-US'],
      defaultLanguage: 'pl-PL',
      currencies: ['PLN'],
      defaultCurrency: 'PLN',
      active: true,
      systemDefault: false,
      status: 'active',
    });
    await em.persist(channel).flush();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('falls back to the channel default language when requested language is unsupported', async () => {
    const slug = `fallback-${Date.now()}`;
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/cms/pages',
      headers: { 'content-type': 'application/json' },
      cookies: adminCookie,
      payload: JSON.stringify({
        name: 'Fallback page',
        slug,
        active: true,
        salesChannelIds: [channel.id],
        languages: ['pl-PL', 'en-US'],
      }),
    });
    expect(created.statusCode).toBe(201);
    const page = (created.json() as { data: { id: string; version: number } }).data;
    const put = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/cms/pages/${page.id}/content/pl-PL`,
      headers: { 'content-type': 'application/json' },
      cookies: adminCookie,
      payload: JSON.stringify({
        data: {
          root: { props: {} },
          content: [{ type: 'cms.Heading', props: { level: 'h1', text: 'Polski fallback' } }],
        },
        version: page.version,
      }),
    });
    expect(put.statusCode).toBe(200);
    const publish = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/cms/pages/${page.id}/publish`,
      cookies: adminCookie,
    });
    expect(publish.statusCode).toBe(200);

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/cms/pages/by-slug?slug=${encodeURIComponent(slug)}&language=fr-FR`,
      headers: { 'x-sales-channel': channel.code },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      data: {
        slug,
        language: 'pl-PL',
      },
    });
  });

  it('chooses among a page\'s other versions by the channel\'s language order, and names only them', async () => {
    const em = h.em();
    const three = em.create(SalesChannel, {
      code: `fallback-order-${Date.now()}`,
      name: { 'pl-PL': 'Fallback order' },
      languages: ['pl-PL', 'en-US', 'de-DE'],
      defaultLanguage: 'pl-PL',
      currencies: ['PLN'],
      defaultCurrency: 'PLN',
      active: true,
      systemDefault: false,
      status: 'active',
    });
    await em.persist(three).flush();
    const slug = `fallback-order-${Date.now()}`;
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/cms/pages',
      cookies: adminCookie,
      payload: { name: 'Two versions', slug, active: true, salesChannelIds: [three.id], languages: ['de-DE', 'en-US'] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const page = (created.json() as { data: { id: string; version: number } }).data;
    let version = page.version;
    for (const language of ['de-DE', 'en-US']) {
      const put = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/cms/pages/${page.id}/content/${language}`,
        cookies: adminCookie,
        payload: { data: { root: { props: {} }, content: [] }, version },
      });
      expect(put.statusCode, put.body).toBe(200);
      version = (put.json() as { data: { version: number } }).data.version;
    }
    const publish = await h.app.inject({ method: 'POST', url: `/api/v1/admin/cms/pages/${page.id}/publish`, cookies: adminCookie });
    expect(publish.statusCode, publish.body).toBe(200);

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/cms/pages/by-slug?slug=${slug}&language=pl-PL`,
      headers: { 'x-sales-channel': three.code },
    });
    const { data } = res.json() as { data: { language: string; url: string; alternates: { language: string }[] } };
    expect(data).toMatchObject({ language: 'en-US', url: `/en/${slug}` });
    expect(data.alternates.map((alternate) => alternate.language).sort()).toEqual(['de-DE', 'en-US']);
  });
});
