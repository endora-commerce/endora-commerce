import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { AdminNotificationMessage } from '@endora-commerce/contracts';
import {
  BELL_TITLE_MAX_LENGTH,
  bellTitle,
  createCrmNotifier,
  crmNotificationText,
  opportunityLinkPath,
  type CrmNotificationText,
} from './crm-notifier.js';

/**
 * A bell entry of this module is translatable
 * (`specs/143-crm-sales-opportunities/spec.md` FR-085, research N-T1).
 *
 * An entry is read by several administrators in different languages, so it is
 * recorded twice over: the finished English sentence, and the address of its
 * template in this module's bundle with the params that fill it. Three things
 * hold the two together, and nothing else in the tree can — the key is read by
 * the Admin UI's bell, which knows nothing of this module:
 *
 *  - every sentence this module records has a key in **both** bundles;
 *  - the English template, filled with the params, **is** the finished
 *    sentence. So the fallback and the translation cannot drift apart, and the
 *    params provably carry nothing the sentence did not already say — which is
 *    the privacy rule a bell entry is held to (it is read outside the tenant
 *    scope: a number and a name, never a title or a text);
 *  - the bundle ships no `notifications.` key this module does not record.
 */

const bundle = (language: 'en' | 'pl'): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<
    string,
    string
  >;

const en = bundle('en');
const pl = bundle('pl');

const fill = (template: string, message: AdminNotificationMessage): string =>
  template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    message.params && name in message.params ? String(message.params[name]) : whole,
  );

const placeholders = (template: string): string[] =>
  [...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1] as string).sort();

/** Every sentence the module records, by the function that composes it. */
const SENTENCES: Record<string, CrmNotificationText> = {
  assigned: crmNotificationText.assigned('OPP-000042'),
  message: crmNotificationText.message('OPP-000042'),
  'mention, the author known': crmNotificationText.mention('OPP-000042', 'Ada Author'),
  'mention, the author unknown': crmNotificationText.mention('OPP-000042', null),
  'event reminder, timed': crmNotificationText.eventReminder({
    name: 'Demo at the warehouse',
    when: 'October 12, 2026, 10:00 AM (Europe/Warsaw)',
    number: 'OPP-000042',
    allDay: false,
  }),
  // `specs/193-admin-form-extensions/` D-300.60.
  // The one kind whose sentence names a document's number, not an Opportunity's.
  'automatic creation refused': crmNotificationText.opportunityAutoCreateRefused('OPP-000042'),
  'event reminder, all day': crmNotificationText.eventReminder({
    name: 'Offer deadline',
    when: 'October 12, 2026',
    number: 'OPP-000042',
    allDay: true,
  }),
};

describe('crmNotificationText', () => {
  it('composes the sentences the bell has always shown', () => {
    expect(Object.fromEntries(Object.entries(SENTENCES).map(([name, text]) => [name, text.title]))).toEqual({
      assigned: 'Opportunity OPP-000042 was assigned to you',
      message: 'New message on opportunity OPP-000042',
      'mention, the author known': 'Ada Author mentioned you in opportunity OPP-000042',
      'mention, the author unknown': 'You were mentioned in opportunity OPP-000042',
      'event reminder, timed': 'Reminder: Demo at the warehouse, October 12, 2026, 10:00 AM (Europe/Warsaw) — opportunity OPP-000042',
      'event reminder, all day': 'Reminder: Offer deadline, all day on October 12, 2026 — opportunity OPP-000042',
      'automatic creation refused': 'No opportunity was created for OPP-000042',
    });
  });

  it.each(Object.entries(SENTENCES))('%s — addresses a key of this module’s bundle, in both languages', (_name, text) => {
    expect(text.titleMessage.scope).toBe('crm');
    expect(text.titleMessage.key).toMatch(/^notifications\.[a-zA-Z]+\.title$/);
    expect(en[text.titleMessage.key], `en ${text.titleMessage.key}`).toBeTypeOf('string');
    expect(pl[text.titleMessage.key], `pl ${text.titleMessage.key}`).toBeTypeOf('string');
  });

  it.each(Object.entries(SENTENCES))('%s — the English template filled with the params is the finished sentence', (_name, text) => {
    expect(fill(en[text.titleMessage.key] as string, text.titleMessage)).toBe(text.title);
  });

  it.each(Object.entries(SENTENCES))('%s — carries exactly the params both templates name', (_name, text) => {
    const given = Object.keys(text.titleMessage.params ?? {}).sort();
    expect(placeholders(en[text.titleMessage.key] as string)).toEqual(given);
    expect(placeholders(pl[text.titleMessage.key] as string)).toEqual(given);
    const filled = fill(pl[text.titleMessage.key] as string, text.titleMessage);
    expect(filled).not.toContain('{');
    expect(filled).toContain('OPP-000042');
  });

  it('gives each sentence a key of its own', () => {
    const keys = Object.values(SENTENCES).map((text) => text.titleMessage.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('is the only reader of the bundle’s notifications.* keys', () => {
    const recorded = Object.values(SENTENCES)
      .flatMap((text) => [text.titleMessage.key, ...(text.bodyMessage ? [text.bodyMessage.key] : [])])
      .sort();
    for (const [language, entries] of [
      ['en', en],
      ['pl', pl],
    ] as const) {
      expect(
        Object.keys(entries)
          .filter((key) => key.startsWith('notifications.'))
          .sort(),
        language,
      ).toEqual(recorded);
    }
  });

  it('a reminder names the Event and its time beside the number — and nothing else (research N-CAL7)', () => {
    // The stated departure from "a number and a name": a reminder has to say
    // of what. It is the Event's name and when it starts; never its
    // description and never the Opportunity's title — the function takes
    // neither, so there is nothing to leak.
    for (const name of ['event reminder, timed', 'event reminder, all day']) {
      expect(Object.keys(SENTENCES[name]?.titleMessage.params ?? {}).sort(), name).toEqual(['name', 'number', 'when']);
    }
  });

  it('leads to the Opportunity, and to the Event on its Events tab when it is about one', () => {
    const id = '00000000-0000-4000-8000-00000000c0de';
    const eventId = '00000000-0000-4000-8000-00000000e0e0';
    expect(opportunityLinkPath(id)).toBe(`/crm/opportunities/${id}`);
    expect(opportunityLinkPath(id, { eventId })).toBe(`/crm/opportunities/${id}?tab=events&event=${eventId}`);
  });

  it('cuts a sentence the bell would refuse, and leaves every other one as it is', () => {
    const short = crmNotificationText.assigned('OPP-000042').title;
    expect(bellTitle(short)).toBe(short);
    const longest = crmNotificationText.eventReminder({
      name: 'x'.repeat(200),
      when: 'October 12, 2026, 10:00 AM (America/Argentina/ComodRivadavia)',
      number: 'OPP-000042',
      allDay: false,
    });
    expect(longest.title.length).toBeGreaterThan(BELL_TITLE_MAX_LENGTH);
    const cut = bellTitle(longest.title);
    expect(cut).toHaveLength(BELL_TITLE_MAX_LENGTH);
    expect(cut.endsWith('…')).toBe(true);
    expect(longest.title.startsWith(cut.slice(0, -1))).toBe(true);
    // The params are what the Admin UI words the entry from: the name is whole there.
    expect(longest.titleMessage.params?.['name']).toHaveLength(200);
  });

  it('translates: the Polish sentence is not the English one', () => {
    for (const text of Object.values(SENTENCES)) {
      expect(pl[text.titleMessage.key]).not.toBe(en[text.titleMessage.key]);
    }
  });
});

describe('the refused automatic creation’s notice (D-300.60)', () => {
  const text = crmNotificationText.opportunityAutoCreateRefused('ZAM/2026/000193');

  it('says, in a body of its own, that a field rule refused it — naming the document number and nothing else', () => {
    expect(text.titleMessage).toEqual({ scope: 'crm', key: 'notifications.opportunityAutoCreateRefused.title', params: { documentNumber: 'ZAM/2026/000193' } });
    expect(text.bodyMessage).toEqual({ scope: 'crm', key: 'notifications.opportunityAutoCreateRefused.body', params: { documentNumber: 'ZAM/2026/000193' } });
    expect(fill(en[text.bodyMessage!.key] as string, text.bodyMessage!)).toBe(text.body);
    expect(text.body).toMatch(/field rule/u);
    for (const language of [en, pl]) {
      expect(placeholders(language[text.titleMessage.key] as string)).toEqual(['documentNumber']);
      expect(placeholders(language[text.bodyMessage!.key] as string)).toEqual(['documentNumber']);
    }
  });

  function record(present: readonly string[]) {
    const recorded: unknown[] = [];
    const notifier = createCrmNotifier(
      { record: async (input: unknown) => { recorded.push(input); return {} as never; } } as never,
      (moduleId) => present.includes(moduleId),
    );
    return { notifier, recorded };
  }
  const notice = (documentKind: 'order' | 'quote_request') => ({
    kind: 'opportunity_auto_create_refused' as const,
    targetAdminUserId: 'admin-1',
    documentKind,
    documentId: 'doc-1',
    documentNumber: 'ZAM/2026/000193',
    organizationId: 'org-1',
    ...text,
  });

  it('is about the document and links to it while its module is present', async () => {
    const { notifier, recorded } = record(['admin_notifications', 'orders', 'quote_requests']);
    expect(await notifier.notify(notice('order'))).toBe('recorded');
    await notifier.notify(notice('quote_request'));
    expect(recorded).toEqual([
      expect.objectContaining({ kind: 'opportunity_auto_create_refused', subjectType: 'order', subjectId: 'doc-1', linkPath: '/orders/doc-1', body: text.body, bodyMessage: text.bodyMessage }),
      expect.objectContaining({ subjectType: 'quote_request', linkPath: '/quote-requests/doc-1' }),
    ]);
  });

  it('links nowhere while the document’s module is off, and records nothing while the bell is off', async () => {
    const off = record(['admin_notifications']);
    await off.notifier.notify(notice('order'));
    expect(off.recorded).toEqual([expect.objectContaining({ linkPath: null })]);
    const bellOff = record(['orders']);
    expect(await bellOff.notifier.notify(notice('order'))).toBe('not-present');
    expect(bellOff.recorded).toEqual([]);
  });
});

describe('a link to a quote’s opportunity (`specs/203-quote-led-crm/` R-13, A-4)', () => {
  const id = '00000000-0000-4000-8000-0000000000aa';
  const eventId = '00000000-0000-4000-8000-0000000000ee';
  const quoteRequestId = '00000000-0000-4000-8000-0000000000bb';

  it('leads to the quote’s page, and to the Event on its CRM events tab', () => {
    expect(opportunityLinkPath(id, {}, { quoteRequestId, mayOpen: true })).toBe(`/quote-requests/${quoteRequestId}`);
    expect(opportunityLinkPath(id, { eventId }, { quoteRequestId, mayOpen: true })).toBe(
      `/quote-requests/${quoteRequestId}?tab=crm.events&event=${eventId}`,
    );
  });

  it('leads nowhere for a reader who may not open quotes — never to the CRM’s page instead', () => {
    expect(opportunityLinkPath(id, {}, { quoteRequestId, mayOpen: false })).toBeNull();
    expect(opportunityLinkPath(id, { eventId }, { quoteRequestId, mayOpen: false })).toBeNull();
  });

  it('is asked for the entry’s recipient, and a classic opportunity keeps the CRM’s page', async () => {
    const recorded: Array<{ linkPath?: string | null }> = [];
    const asked: Array<[string, string]> = [];
    const notifier = createCrmNotifier(
      { record: async (input: { linkPath?: string | null }) => { recorded.push(input); return {} as never; } } as never,
      () => true,
      async (opportunityId, adminUserId) => {
        asked.push([opportunityId, adminUserId]);
        return adminUserId === 'may-open' ? { quoteRequestId, mayOpen: true } : adminUserId === 'may-not' ? { quoteRequestId, mayOpen: false } : null;
      },
    );
    const text = crmNotificationText.assigned('OPP-000042');
    for (const targetAdminUserId of ['may-open', 'may-not', 'classic']) {
      await notifier.notify({ kind: 'crm.opportunity.assigned', targetAdminUserId, opportunityId: id, ...text });
    }
    expect(asked).toEqual([[id, 'may-open'], [id, 'may-not'], [id, 'classic']]);
    expect(recorded.map((entry) => entry.linkPath)).toEqual([
      `/quote-requests/${quoteRequestId}`,
      null,
      `/crm/opportunities/${id}`,
    ]);
  });
});
