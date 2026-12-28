import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/** What a campaign's e-mail holds beside its own blocks: the embedded e-mail blocks and the unsubscribe link. */
const BASE = '/api/v1/admin/newsletter';
const cookies = { b2b_session: 'stub-admin-session' };
const text = (words: string): Record<string, unknown> => ({
  type: 'transactional_emails.EmailText',
  props: { id: 't', text: words },
});
const tree = (...content: unknown[]): Record<string, unknown> => ({ root: { props: {} }, content, zones: {} });
const embed = (code: string): Record<string, unknown> => ({
  type: 'transactional_emails.EmailInsertBlock',
  props: { id: code, code },
});

describe('the content of a campaign', () => {
  let h: BackendServerHandle;
  const code = `delivery_${Date.now()}`;

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function post(url: string, payload: Record<string, unknown>): Promise<Record<string, string>> {
    const res = await h.app.inject({ method: 'POST', url: `${BASE}${url}`, cookies, payload });
    expect(res.statusCode, res.body).toBeLessThan(300);
    return res.json<{ data: Record<string, string> }>().data;
  }
  async function preview(content: Record<string, unknown>, language: string): Promise<Record<string, string>> {
    const campaign = await post('/campaigns', { name: 'December', subject: 'News', language, content, targetType: 'tag' });
    return post(`/campaigns/${campaign['id']}/preview`, {});
  }

  it('holds the embedded e-mail block', async () => {
    await post('/blocks', { code, name: 'Delivery', content: tree(text('Free delivery this week')) });
    const mail = await preview(tree(text('Hello'), embed(code)), 'en-US');
    expect(mail['html']).toContain('Free delivery this week');
    expect(mail['text']).toContain('Free delivery this week');
  });

  it('keeps the link of the footer the module comes with, and adds none beside it', async () => {
    const mail = await preview(tree(text('Hello'), embed('newsletter_default_footer')), 'pl-PL');
    const url = 'https://example.com/newsletter/unsubscribe?token=sample';
    // The stored footer has a divider; the mandatory fallback is just a legal line.
    expect(mail['html']).toContain('<hr');
    expect(mail['html']).toContain(`href="${url}"`);
    expect(mail['html']).toContain('>Wypisz się</a>');
    expect(mail['text']).toContain(`Wypisz się: ${url}`);
    for (const part of [mail['html']!, mail['text']!]) {
      expect(part).toContain('zapisano ten adres do naszego newslettera');
      expect(part.split(url)).toHaveLength(2);
    }
  });

  it('gets an unsubscribe link in its language when its author added none', async () => {
    const mail = await preview(tree(text('Cześć')), 'pl-PL');
    expect(mail['html']).toMatch(/href="https:\/\/example\.com\/newsletter\/unsubscribe\?token=sample"[^>]*>Wypisz się<\/a>/);
    expect(mail['text']).toContain('https://example.com/newsletter/unsubscribe?token=sample');
  });
});
