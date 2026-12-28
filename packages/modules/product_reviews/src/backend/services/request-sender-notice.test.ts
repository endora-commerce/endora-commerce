import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequestSenderNotice } from './request-sender-notice.js';

/** `specs/215-product-reviews/` contracts/communication-consents.md §1a — why a channel asks nobody. */
describe('the notice beside the switch of review requests', () => {
  const noticeOf = (channels: Record<string, { on: boolean; stated: boolean; unnamedIn?: string }>) =>
    createRequestSenderNotice({
      listChannels: async () => Object.keys(channels).map((id) => ({ id, languages: ['en-US', 'pl-PL'] })),
      requestsSwitchedOn: async (id) => channels[id]!.on,
      consentSenderStated: async (id) => channels[id]!.stated,
      canBeAgreedTo: async (id, language) => channels[id]!.unnamedIn !== language,
    }).notice({} as never);

  it('is shown while a channel it is on for has not stated its sender', async () => {
    expect(await noticeOf({ a: { on: true, stated: true }, b: { on: true, stated: false } })).toMatchObject({ code: 'consent_sender_missing' });
  });

  it('is shown while the consent text of a language does not name the sender', async () => {
    expect(await noticeOf({ a: { on: true, stated: true, unnamedIn: 'pl-PL' } })).toMatchObject({ code: 'consent_text_unnamed' });
    expect(await noticeOf({ a: { on: false, stated: true, unnamedIn: 'pl-PL' } })).toBeNull();
  });

  it('is silent while every channel that asks has, and while none asks', async () => {
    expect(await noticeOf({ a: { on: true, stated: true }, b: { on: false, stated: false } })).toBeNull();
    expect(await noticeOf({})).toBeNull();
  });

  it.each(['en', 'pl'])('has its text in %s', (language) => {
    const bundle = JSON.parse(readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;
    for (const code of ['consent_sender_missing', 'consent_text_unnamed']) {
      expect(bundle[`settingLabels.product_reviews.requests_enabled.notice.${code}`], code).toBeTruthy();
    }
  });
});
