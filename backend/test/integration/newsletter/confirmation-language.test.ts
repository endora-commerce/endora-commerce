import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { SalesChannel } from '../../../../packages/modules/sales_channels/dist/backend/entities/sales-channel.entity.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/backend-server.js';

/**
 * The confirmation e-mail of a newsletter sign-up is written in the language of
 * the page the visitor signed up on, otherwise in the channel's default one,
 * and its link opens a page in that language.
 */
describe('newsletter confirmation e-mail — language', () => {
  const mailer = new InMemoryMailer();
  const run = `confirm-lang-${Date.now()}`;
  let h: BackendServerHandle;
  let restore: { languages: string[]; defaultLanguage: string };

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    restore = await setLanguages({ languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL' });
  });
  afterAll(async () => {
    await setLanguages(restore);
    await teardownBackendServer(h);
  });

  async function setLanguages(next: { languages: string[]; defaultLanguage: string }) {
    const em = h.em().fork();
    const channel = await em.findOneOrFail(SalesChannel, { code: 'default' });
    const before = { languages: channel.languages, defaultLanguage: channel.defaultLanguage };
    Object.assign(channel, next);
    await em.flush();
    return before;
  }

  async function signUp(address: string, language?: string) {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/newsletter/subscribe',
      headers: { 'x-sales-channel': 'default' },
      payload: { email: address, channelCode: 'default', consents: ['newsletter_marketing'], ...(language ? { language } : {}) },
    });
    expect(res.statusCode, res.body).toBe(200);
    return vi.waitFor(() => {
      const sent = mailer.sent.find((message) => message.to === address);
      if (!sent) throw new Error('no confirmation e-mail');
      return sent;
    });
  }

  async function landing(text: string): Promise<string> {
    const url = new URL(/https?:\/\/\S+\/newsletter\/confirm\?token=\S+/.exec(text)![0]);
    const res = await h.app.inject({ method: 'GET', url: `${url.pathname}${url.search}` });
    expect(res.statusCode).toBe(302);
    return new URL(String(res.headers['location'])).pathname;
  }

  it.each([
    ['the page is Polish', 'pl-PL', 'Potwierdź zapis do newslettera', '/pl/newsletter/confirm'],
    ['the page is English', 'en-US', 'Confirm your newsletter subscription', '/en/newsletter/confirm'],
    ['the page names no language', undefined, 'Potwierdź zapis do newslettera', '/pl/newsletter/confirm'],
    ['the channel does not have the language', 'de-DE', 'Potwierdź zapis do newslettera', '/pl/newsletter/confirm'],
  ])('%s', async (_case, language, subject, page) => {
    const message = await signUp(`${run}-${language ?? 'none'}@example.test`, language);
    expect(message.subject).toBe(subject);
    expect(await landing(message.text)).toBe(page);
  });
});
